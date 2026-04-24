const express = require('express');
const session = require('express-session');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { Client } = require('pg');
const { 
  S3Client, 
  PutObjectCommand,
  GetObjectCommand 
} = require('@aws-sdk/client-s3');
const { 
  SQSClient, 
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand 
} = require('@aws-sdk/client-sqs');
const { 
  SNSClient, 
  PublishCommand 
} = require('@aws-sdk/client-sns');
const { 
  DynamoDBClient,
  PutItemCommand,
  QueryCommand 
} = require('@aws-sdk/client-dynamodb');
const { 
  CloudWatchClient,
  PutMetricDataCommand 
} = require('@aws-sdk/client-cloudwatch');
const { 
  SecretsManagerClient,
  GetSecretValueCommand 
} = require('@aws-sdk/client-secrets-manager');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const winston = require('winston');

// AWS Configuration — gunakan IAM Role otomatis di EC2/EB (tidak perlu credentials manual)
const AWS_REGION = process.env.AWS_REGION || 'us-west-2';
const awsConfig = { region: AWS_REGION };

// Initialize AWS clients (singleton, pakai IAM Role dari instance)
const clients = {
  s3:             new S3Client(awsConfig),
  sqs:            new SQSClient(awsConfig),
  sns:            new SNSClient(awsConfig),
  dynamodb:       new DynamoDBClient(awsConfig),
  cloudwatch:     new CloudWatchClient(awsConfig),
  secretsManager: new SecretsManagerClient(awsConfig)
};
let dbClient = null;

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadPath = path.join(__dirname, 'uploads');
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    cb(null, uploadPath);
  },
  filename: (req, file, cb) => {
    cb(null, Date.now() + '-' + file.originalname);
  }
});
const upload = multer({ storage });

// Logger setup
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ 
      filename: 'error.log', 
      level: 'error' 
    }),
    new winston.transports.File({ 
      filename: 'combined.log' 
    })
  ]
});

// Application setup
const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static('uploads'));
app.use('/static', express.static('public'));

// Session configuration
app.use(session({
  secret: process.env.SESSION_SECRET || 'stockmaster-secret',
  resave: false,
  saveUninitialized: true,
  cookie: { secure: false }
}));

// AWS credentials diambil otomatis dari IAM Role instance (tidak perlu endpoint ini)
// app.post('/api/aws-config') — dihapus, tidak diperlukan di EC2/EB

// Database connection endpoint — bisa dipanggil manual untuk reconnect
app.post('/api/db-connect', async (req, res) => {
  try {
    await connectDatabase();
    await logAudit('DATABASE_CONNECT', 'Database reconnect requested', req.session?.userId || 'system');
    res.json({ success: true, message: 'Database connected successfully' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Product Management Endpoints
app.get('/api/products', authenticate, async (req, res) => {
  try {
    const result = await dbClient.query(`
      SELECT p.*, c.name as category_name 
      FROM products p 
      LEFT JOIN categories c ON p.category_id = c.id 
      ORDER BY p.created_at DESC
    `);
    
    // Send to SQS for async processing
    await sendToSQS('PRODUCTS_FETCHED', {
      userId: req.session.userId,
      count: result.rows.length
    });
    
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/products', authenticate, upload.single('image'), async (req, res) => {
  try {
    const { name, description, sku, price, category_id, initial_stock } = req.body;
    
    // Upload image to S3 if exists
    let imageUrl = null;
    if (req.file) {
      const fileContent = fs.readFileSync(req.file.path);
      const uploadParams = {
        Bucket: process.env.S3_BUCKET || 'stockmaster-static-<studentid>',
        Key: `products/${Date.now()}-${req.file.originalname}`,
        Body: fileContent,
        ContentType: req.file.mimetype
      };
      
      await clients.s3.send(new PutObjectCommand(uploadParams));
      imageUrl = `https://${uploadParams.Bucket}.s3.us-west-2.amazonaws.com/${uploadParams.Key}`;
      
      // Clean up local file
      fs.unlinkSync(req.file.path);
    }
    
    const result = await dbClient.query(
      `INSERT INTO products 
       (name, description, sku, price, category_id, stock_quantity, image_url) 
       VALUES ($1, $2, $3, $4, $5, $6, $7) 
       RETURNING *`,
      [name, description, sku, parseFloat(price), category_id, 
       parseInt(initial_stock), imageUrl]
    );
    
    // Log to DynamoDB
    await logAudit('PRODUCT_CREATED', `Product ${name} created`, req.session.userId);
    
    // Send SNS notification
    await publishSNSNotification(
      'New Product Created',
      `Product "${name}" has been added to inventory by user ${req.session.userId}`,
      'info'
    );
    
    // Send to SQS for inventory update
    await sendToSQS('INVENTORY_UPDATE', {
      productId: result.rows[0].id,
      stockChange: parseInt(initial_stock),
      type: 'INITIAL'
    });
    
    // Send custom metric to CloudWatch
    await sendMetricData('Products', 'Created', 1);
    
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Stock Management Endpoints
app.post('/api/stock/adjust', authenticate, async (req, res) => {
  try {
    const { product_id, adjustment, reason, type } = req.body;
    
    // Start transaction
    await dbClient.query('BEGIN');
    
    // Update stock
    const updateResult = await dbClient.query(
      `UPDATE products 
       SET stock_quantity = stock_quantity + $1,
           updated_at = NOW()
       WHERE id = $2 
       RETURNING *`,
      [parseInt(adjustment), product_id]
    );
    
    if (updateResult.rows.length === 0) {
      throw new Error('Product not found');
    }
    
    // Create stock transaction record
    const transactionResult = await dbClient.query(
      `INSERT INTO stock_transactions 
       (product_id, adjustment, type, reason, user_id) 
       VALUES ($1, $2, $3, $4, $5) 
       RETURNING *`,
      [product_id, adjustment, type, reason, req.session.userId]
    );
    
    await dbClient.query('COMMIT');
    
    // Check low stock alert
    if (updateResult.rows[0].stock_quantity < 10) {
      await publishSNSNotification(
        'Low Stock Alert',
        `Product "${updateResult.rows[0].name}" is running low. Current stock: ${updateResult.rows[0].stock_quantity}`,
        'warning'
      );
      
      // Send custom metric
      await sendMetricData('Stock', 'LowStockAlert', 1);
    }
    
    // Send to SQS for async reporting
    await sendToSQS('STOCK_ADJUSTED', {
      productId: product_id,
      adjustment,
      finalStock: updateResult.rows[0].stock_quantity
    });
    
    // Log audit
    await logAudit('STOCK_ADJUSTED', 
      `Stock adjusted by ${adjustment} for product ${product_id}`, 
      req.session.userId
    );
    
    res.json({
      product: updateResult.rows[0],
      transaction: transactionResult.rows[0]
    });
  } catch (error) {
    await dbClient.query('ROLLBACK');
    res.status(500).json({ error: error.message });
  }
});

// Purchase Order Management
app.post('/api/purchase-orders', authenticate, async (req, res) => {
  try {
    const { supplier_id, items, expected_delivery } = req.body;
    
    const result = await dbClient.query(
      `INSERT INTO purchase_orders 
       (supplier_id, status, expected_delivery, created_by) 
       VALUES ($1, 'PENDING', $2, $3) 
       RETURNING *`,
      [supplier_id, expected_delivery, req.session.userId]
    );
    
    const poId = result.rows[0].id;
    
    // Add items
    for (const item of items) {
      await dbClient.query(
        `INSERT INTO purchase_order_items 
         (purchase_order_id, product_id, quantity, unit_price) 
         VALUES ($1, $2, $3, $4)`,
        [poId, item.product_id, item.quantity, item.unit_price]
      );
    }
    
    // Send to SQS for supplier notification
    await sendToSQS('PURCHASE_ORDER_CREATED', {
      poId,
      supplierId: supplier_id,
      totalItems: items.length
    });
    
    // Send SNS notification
    await publishSNSNotification(
      'New Purchase Order',
      `Purchase Order #${poId} created with ${items.length} items`,
      'info'
    );
    
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Reporting Endpoints
app.get('/api/reports/inventory', authenticate, async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    
    const reportData = await dbClient.query(
      `SELECT 
        p.name,
        p.sku,
        p.stock_quantity,
        SUM(CASE WHEN st.type = 'IN' THEN st.adjustment ELSE 0 END) as total_in,
        SUM(CASE WHEN st.type = 'OUT' THEN st.adjustment ELSE 0 END) as total_out
       FROM products p
       LEFT JOIN stock_transactions st ON p.id = st.product_id
       WHERE st.created_at BETWEEN $1 AND $2
       GROUP BY p.id, p.name, p.sku, p.stock_quantity
       ORDER BY p.name`,
      [start_date || '2024-01-01', end_date || '2024-12-31']
    );
    
    // Store report in DynamoDB
    await logReport('INVENTORY_REPORT', {
      generatedBy: req.session.userId,
      dateRange: { start_date, end_date },
      recordCount: reportData.rows.length
    });
    
    res.json(reportData.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// User Management Endpoints
app.post('/api/users/register', async (req, res) => {
  try {
    const { username, email, password, role } = req.body;
    
    const hashedPassword = await bcrypt.hash(password, 10);
    
    const result = await dbClient.query(
      `INSERT INTO users (username, email, password_hash, role) 
       VALUES ($1, $2, $3, $4) 
       RETURNING id, username, email, role, created_at`,
      [username, email, hashedPassword, role || 'USER']
    );
    
    // Log audit
    await logAudit('USER_REGISTERED', `New user registered: ${username}`, 'system');
    
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/users/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    
    const result = await dbClient.query(
      'SELECT * FROM users WHERE username = $1',
      [username]
    );
    
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    const user = result.rows[0];
    const validPassword = await bcrypt.compare(password, user.password_hash);
    
    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    // Create session
    req.session.userId = user.id;
    req.session.userRole = user.role;
    
    // Generate JWT token
    const token = jwt.sign(
      { userId: user.id, role: user.role },
      process.env.JWT_SECRET || 'stockmaster-jwt-secret',
      { expiresIn: '24h' }
    );
    
    // Log audit
    await logAudit('USER_LOGIN', `User ${username} logged in`, user.id);
    
    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Helper Functions
async function authenticate(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  
  try {
    const decoded = jwt.verify(
      token, 
      process.env.JWT_SECRET || 'stockmaster-jwt-secret'
    );
    req.session.userId = decoded.userId;
    req.session.userRole = decoded.role;
    next();
  } catch (error) {
    res.status(401).json({ error: 'Invalid token' });
  }
}

async function logAudit(action, details, userId) {
  try {
    const command = new PutItemCommand({
      TableName: process.env.DYNAMODB_TABLE || 'stockmaster-audit-log',
      Item: {
        auditId: { S: `audit-${Date.now()}-${Math.random().toString(36).substr(2, 9)}` },
        action: { S: action },
        details: { S: details },
        userId: { S: userId || 'system' },
        timestamp: { N: Date.now().toString() },
        ipAddress: { S: '127.0.0.1' } // In production, get from request
      }
    });
    
    await clients.dynamodb.send(command);
  } catch (error) {
    console.error('Audit log error:', error);
  }
}

async function logReport(reportType, data) {
  try {
    const command = new PutItemCommand({
      TableName: process.env.DYNAMODB_TABLE || 'stockmaster-audit-log',
      Item: {
        reportId: { S: `report-${Date.now()}` },
        reportType: { S: reportType },
        data: { S: JSON.stringify(data) },
        generatedAt: { N: Date.now().toString() }
      }
    });
    
    await clients.dynamodb.send(command);
  } catch (error) {
    console.error('Report log error:', error);
  }
}

async function sendToSQS(eventType, data) {
  try {
    const command = new SendMessageCommand({
      QueueUrl: process.env.SQS_QUEUE_URL || 'https://sqs.us-west-2.amazonaws.com/xxxxxxxx/stockmaster-inventory-queue',
      MessageBody: JSON.stringify({
        eventType,
        data,
        timestamp: Date.now()
      })
    });
    
    await clients.sqs.send(command);
  } catch (error) {
    console.error('SQS send error:', error);
  }
}

async function publishSNSNotification(subject, message, severity) {
  try {
    const command = new PublishCommand({
      TopicArn: process.env.SNS_TOPIC_ARN || 'arn:aws:sns:us-west-2:xxxxxxxx:stockmaster-alerts-topic',
      Subject: subject,
      Message: JSON.stringify({
        severity,
        message,
        timestamp: new Date().toISOString(),
        environment: 'production'
      })
    });
    
    await clients.sns.send(command);
  } catch (error) {
    console.error('SNS publish error:', error);
  }
}

async function sendMetricData(namespace, metricName, value) {
  try {
    const command = new PutMetricDataCommand({
      Namespace: 'StockMaster',
      MetricData: [
        {
          MetricName: metricName,
          Value: value,
          Unit: 'Count',
          Timestamp: new Date()
        }
      ]
    });
    
    await clients.cloudwatch.send(command);
  } catch (error) {
    console.error('CloudWatch metric error:', error);
  }
}


// ── Categories ────────────────────────────────────────────
app.get('/api/categories', authenticate, async (req, res) => {
  try {
    const result = await dbClient.query('SELECT * FROM categories ORDER BY name');
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/categories', authenticate, async (req, res) => {
  try {
    const { name, description, parent_id } = req.body;
    const result = await dbClient.query(
      'INSERT INTO categories (name, description, parent_id) VALUES ($1,$2,$3) RETURNING *',
      [name, description||null, parent_id||null]
    );
    await logAudit('CATEGORY_CREATED', `Category "${name}" created`, req.session.userId);
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/categories/:id', authenticate, async (req, res) => {
  try {
    const { name, description } = req.body;
    const result = await dbClient.query(
      'UPDATE categories SET name=$1, description=$2 WHERE id=$3 RETURNING *',
      [name, description, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/categories/:id', authenticate, async (req, res) => {
  try {
    await dbClient.query('DELETE FROM categories WHERE id=$1', [req.params.id]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Suppliers ─────────────────────────────────────────────
app.get('/api/suppliers', authenticate, async (req, res) => {
  try {
    const result = await dbClient.query('SELECT * FROM suppliers ORDER BY name');
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/suppliers', authenticate, async (req, res) => {
  try {
    const { name, contact_person, email, phone, address } = req.body;
    const result = await dbClient.query(
      'INSERT INTO suppliers (name,contact_person,email,phone,address) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [name, contact_person, email, phone, address]
    );
    await logAudit('SUPPLIER_CREATED', `Supplier "${name}" created`, req.session.userId);
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/suppliers/:id', authenticate, async (req, res) => {
  try {
    const { name, contact_person, email, phone, address } = req.body;
    const result = await dbClient.query(
      'UPDATE suppliers SET name=$1,contact_person=$2,email=$3,phone=$4,address=$5 WHERE id=$6 RETURNING *',
      [name, contact_person, email, phone, address, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/suppliers/:id', authenticate, async (req, res) => {
  try {
    await dbClient.query('DELETE FROM suppliers WHERE id=$1', [req.params.id]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Purchase Orders ───────────────────────────────────────
app.get('/api/purchase-orders', authenticate, async (req, res) => {
  try {
    const result = await dbClient.query(`
      SELECT po.*, s.name as supplier_name,
             u.username as created_by_name,
             json_agg(json_build_object(
               'id', poi.id,
               'product_id', poi.product_id,
               'product_name', p.name,
               'quantity', poi.quantity,
               'unit_price', poi.unit_price,
               'received_quantity', poi.received_quantity
             )) FILTER (WHERE poi.id IS NOT NULL) as items
      FROM purchase_orders po
      LEFT JOIN suppliers s ON po.supplier_id = s.id
      LEFT JOIN users u ON po.created_by = u.id
      LEFT JOIN purchase_order_items poi ON po.id = poi.purchase_order_id
      LEFT JOIN products p ON poi.product_id = p.id
      GROUP BY po.id, s.name, u.username
      ORDER BY po.created_at DESC
    `);
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/purchase-orders/:id', authenticate, async (req, res) => {
  try {
    const result = await dbClient.query(`
      SELECT po.*, s.name as supplier_name,
             json_agg(json_build_object(
               'id', poi.id, 'product_id', poi.product_id,
               'product_name', p.name, 'quantity', poi.quantity,
               'unit_price', poi.unit_price, 'received_quantity', poi.received_quantity
             )) FILTER (WHERE poi.id IS NOT NULL) as items
      FROM purchase_orders po
      LEFT JOIN suppliers s ON po.supplier_id = s.id
      LEFT JOIN purchase_order_items poi ON po.id = poi.purchase_order_id
      LEFT JOIN products p ON poi.product_id = p.id
      WHERE po.id = $1
      GROUP BY po.id, s.name
    `, [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/purchase-orders/:id/status', authenticate, async (req, res) => {
  try {
    const { status } = req.body;
    const result = await dbClient.query(
      'UPDATE purchase_orders SET status=$1, updated_at=NOW() WHERE id=$2 RETURNING *',
      [status, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    await logAudit('PO_STATUS_UPDATED', `PO #${req.params.id} status → ${status}`, req.session.userId);
    await sendToSQS('PURCHASE_ORDER_UPDATED', { poId: req.params.id, status });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Products CRUD (tambah GET by id, PUT, DELETE) ─────────
app.get('/api/products/:id', authenticate, async (req, res) => {
  try {
    const result = await dbClient.query(
      'SELECT p.*, c.name as category_name FROM products p LEFT JOIN categories c ON p.category_id=c.id WHERE p.id=$1',
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/products/:id', authenticate, async (req, res) => {
  try {
    const { name, description, price, category_id, min_stock_level } = req.body;
    const result = await dbClient.query(
      'UPDATE products SET name=$1,description=$2,price=$3,category_id=$4,min_stock_level=$5,updated_at=NOW() WHERE id=$6 RETURNING *',
      [name, description, parseFloat(price), category_id, min_stock_level, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    await logAudit('PRODUCT_UPDATED', `Product "${name}" updated`, req.session.userId);
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/products/:id', authenticate, async (req, res) => {
  try {
    await dbClient.query('DELETE FROM products WHERE id=$1', [req.params.id]);
    await logAudit('PRODUCT_DELETED', `Product ID ${req.params.id} deleted`, req.session.userId);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Stock Transactions History ────────────────────────────
app.get('/api/stock/history', authenticate, async (req, res) => {
  try {
    const { product_id, limit } = req.query;
    let query = `SELECT st.*, p.name as product_name, u.username
                 FROM stock_transactions st
                 JOIN products p ON st.product_id = p.id
                 LEFT JOIN users u ON st.user_id = u.id`;
    const params = [];
    if (product_id) { query += ' WHERE st.product_id = $1'; params.push(product_id); }
    query += ' ORDER BY st.created_at DESC LIMIT $' + (params.length+1);
    params.push(parseInt(limit)||50);
    const result = await dbClient.query(query, params);
    res.json(result.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Health check endpoint
app.get('/health', async (req, res) => {
  // Test koneksi DB jika ada
  let dbStatus = 'Disconnected';
  if (dbClient) {
    try {
      await dbClient.query('SELECT 1');
      dbStatus = 'Connected';
    } catch (e) {
      dbStatus = 'Error: ' + e.message;
      dbClient = null;
    }
  }

  const health = {
    status: 'OK',
    timestamp: new Date().toISOString(),
    services: {
      database: dbStatus,
      aws: 'IAM Role (auto)'
    }
  };

  await sendMetricData('Application', 'HealthCheck', 1).catch(() => {});
  res.json(health);
});

// ── Auto-connect database saat startup ──────────────────
async function connectDatabase() {
  try {
    const SECRET_ID = process.env.DB_SECRET_ID || 'stockmaster-db-secret';
    let dbUser     = process.env.DB_USER     || 'stockmaster_admin';
    let dbPassword = process.env.DB_PASSWORD || '';

    // Coba ambil credentials dari Secrets Manager jika DB_PASSWORD tidak di-set
    if (!dbPassword) {
      try {
        const secretCommand = new GetSecretValueCommand({ SecretId: SECRET_ID });
        const secret = await clients.secretsManager.send(secretCommand);
        const creds = JSON.parse(secret.SecretString);
        dbUser     = creds.username || dbUser;
        dbPassword = creds.password || dbPassword;
        logger.info('DB credentials loaded from Secrets Manager');
      } catch (secretErr) {
        logger.warn('Secrets Manager tidak tersedia, pakai env vars: ' + secretErr.message);
      }
    }

    dbClient = new Client({
      host:     process.env.DB_HOST     || 'localhost',
      port:     parseInt(process.env.DB_PORT || '5432'),
      database: process.env.DB_NAME     || 'stockmaster_prod',
      user:     dbUser,
      password: dbPassword,
      ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
      connectionTimeoutMillis: 10000,
    });

    await dbClient.connect();
    logger.info('Database connected successfully');
    console.log('✓ Database connected');

    // Handle unexpected disconnect — reconnect otomatis
    dbClient.on('error', async (err) => {
      logger.error('Database connection error: ' + err.message);
      dbClient = null;
      setTimeout(connectDatabase, 5000);
    });

  } catch (err) {
    logger.error('Database connection failed: ' + err.message);
    console.error('✗ Database connection failed:', err.message);
    dbClient = null;
    // Retry setelah 10 detik
    setTimeout(connectDatabase, 10000);
  }
}

// ── Route / → serve frontend ────────────────────────────
app.get('/', (req, res) => {
  res.sendFile(require('path').join(__dirname, 'public', 'index.html'));
});

// Fallback: semua route yang tidak dikenal → index.html (SPA support)
app.get('*', (req, res, next) => {
  // Lewati API routes dan static files
  if (req.path.startsWith('/api/') || req.path.startsWith('/health') ||
      req.path.startsWith('/static/') || req.path.startsWith('/uploads/')) {
    return next();
  }
  res.sendFile(require('path').join(__dirname, 'public', 'index.html'));
});

// ── Start server ─────────────────────────────────────────
app.listen(PORT, async () => {
  console.log(`StockMaster API running on port ${PORT}`);
  logger.info(`Server started on port ${PORT}`);
  // Auto-connect DB saat server start
  await connectDatabase();
});