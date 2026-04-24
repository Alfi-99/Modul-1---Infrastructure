# Panduan Lengkap Infrastruktur AWS — StockMaster
### Berdasarkan Modul 1 - Infrastructure (LKS Cloud Computing Jakarta)

> [!IMPORTANT]
> - Region: **us-west-2 (Oregon)**
> - IAM Role: **LabRole** | IAM Instance Profile: **LabInstanceProfile**
> - Semua nama resource diawali `stockmaster-`
> - Ganti `<studentid>` dengan NIM/ID kamu

---

## Urutan Pengerjaan (Task List Modul)
1. Login AWS Console
2. **VPC & Networking**
3. **RDS PostgreSQL**
4. **EFS**
5. **S3**
6. **SNS & SQS**
7. **DynamoDB**
8. **Elastic Beanstalk (Deploy App)**
9. **CloudWatch Dashboard & Alarms**
10. **Testing & Verification**

---

## Diagram Arsitektur

```
Internet (Users)
      |
      v
[ALB - stockmaster-alb-sg]  Port 80/443
      |
      v
[Elastic Beanstalk - stockmaster-prod]
  public-2a & public-2b
  EC2 t3.small (min:2, max:6)
  stockmaster-eb-sg
      |
      |---> [EFS stockmaster-efs]  private-2a & 2b
      |---> [RDS PostgreSQL 15]    private-2a & 2b (Multi-AZ)
      |---> [S3] stockmaster-static & stockmaster-backup
      |---> [SQS] stockmaster-inventory-queue + DLQ
      |---> [SNS] stockmaster-alerts-topic
      |---> [DynamoDB] stockmaster-audit-log
      '---> [Secrets Manager] stockmaster-db-secret

VPC: stockmaster-vpc (10.180.0.0/16)
  Public : 10.180.1.0/24 (2a), 10.180.2.0/24 (2b)  --> IGW
  Private: 10.180.10.0/24 (2a), 10.180.11.0/24 (2b) --> NAT GW
```

---

## BAGIAN 1 — VPC & NETWORKING

### Langkah 1: Login AWS Console
1. Buka [https://console.aws.amazon.com](https://console.aws.amazon.com)
2. Pastikan **Region**: **us-west-2 (Oregon)**

---

### Langkah 2: Buat VPC

1. Buka **VPC** → **Your VPCs** → **Create VPC**
2. Pilih **VPC only**
3. Isi:
   - **Name**: `stockmaster-vpc`
   - **IPv4 CIDR**: `10.180.0.0/16`
   - **Tenancy**: Default
4. **Enable DNS hostnames**: centang ✅
5. **Enable DNS resolution**: centang ✅
6. Klik **Create VPC**

---

### Langkah 3: Buat 4 Subnet

Buka **Subnets** → **Create subnet** → pilih VPC `stockmaster-vpc`

Buat 4 subnet berikut:

| Nama | AZ | CIDR | Tipe |
|------|----|------|------|
| `stockmaster-public-2a` | us-west-2a | `10.180.1.0/24` | Public |
| `stockmaster-public-2b` | us-west-2b | `10.180.2.0/24` | Public |
| `stockmaster-private-2a` | us-west-2a | `10.180.10.0/24` | Private |
| `stockmaster-private-2b` | us-west-2b | `10.180.11.0/24` | Private |

Setelah buat subnet **public**, aktifkan auto-assign IP:
- Pilih subnet → **Actions** → **Edit subnet settings**
- Centang **Enable auto-assign public IPv4 address** → Save

---

### Langkah 4: Buat Internet Gateway

1. **Internet Gateways** → **Create internet gateway**
2. **Name**: `stockmaster-igw`
3. Klik **Create**
4. Pilih `stockmaster-igw` → **Actions** → **Attach to VPC** → pilih `stockmaster-vpc`

---

### Langkah 5: Buat NAT Gateway

1. **NAT Gateways** → **Create NAT gateway**
2. **Name**: `stockmaster-nat`
3. **Subnet**: `stockmaster-public-2a`
4. **Connectivity type**: Public
5. Klik **Allocate Elastic IP**
6. Klik **Create NAT gateway**

> [!WARNING]
> Tunggu status NAT Gateway **Available** sebelum lanjut.

---

### Langkah 6: Buat Route Tables

**Route Table Public:**
1. **Route Tables** → **Create route table**
2. **Name**: `stockmaster-rtb-public` | **VPC**: `stockmaster-vpc`
3. Tab **Routes** → **Edit routes** → **Add route**:
   - Destination: `0.0.0.0/0` | Target: `stockmaster-igw`
4. Tab **Subnet associations** → **Edit** → centang `stockmaster-public-2a` dan `stockmaster-public-2b`

**Route Table Private:**
1. **Create route table**
2. **Name**: `stockmaster-rtb-private` | **VPC**: `stockmaster-vpc`
3. **Edit routes** → **Add route**:
   - Destination: `0.0.0.0/0` | Target: `stockmaster-nat`
4. **Subnet associations** → centang `stockmaster-private-2a` dan `stockmaster-private-2b`

---

### Langkah 7: Buat 4 Security Groups

Buka **Security Groups** → **Create security group** (VPC: `stockmaster-vpc`)

#### SG 1 — ALB-SG
- **Name**: `stockmaster-alb-sg`
- **Description**: Security group for Application Load Balancer
- **Inbound rules**:

| Type | Port | Source |
|------|------|--------|
| HTTP | 80 | 0.0.0.0/0 |
| HTTPS | 443 | 0.0.0.0/0 |

#### SG 2 — EB-SG
- **Name**: `stockmaster-eb-sg`
- **Description**: Security group for Elastic Beanstalk instances
- **Inbound rules**:

| Type | Port | Source |
|------|------|--------|
| HTTP | 80 | `stockmaster-alb-sg` |
| Custom TCP | 3000 | `stockmaster-alb-sg` |
| SSH | 22 | 10.180.0.0/16 |

#### SG 3 — RDS-SG
- **Name**: `stockmaster-rds-sg`
- **Description**: Security group for RDS database
- **Inbound rules**:

| Type | Port | Source |
|------|------|--------|
| PostgreSQL | 5432 | `stockmaster-eb-sg` |

#### SG 4 — EFS-SG
- **Name**: `stockmaster-efs-sg`
- **Description**: Security group for Amazon EFS shared storage
- **Inbound rules**:

| Type | Port | Source |
|------|------|--------|
| NFS | 2049 | `stockmaster-eb-sg` |

---

## BAGIAN 2 — RDS POSTGRESQL

### Langkah 8: Buat DB Subnet Group

1. **RDS** → **Subnet groups** → **Create DB subnet group**
2. **Name**: `stockmaster-db-subnet-group`
3. **VPC**: `stockmaster-vpc`
4. **Add subnets**:
   - AZ `us-west-2a` → `stockmaster-private-2a`
   - AZ `us-west-2b` → `stockmaster-private-2b`
5. Klik **Create**

---

### Langkah 9: Buat RDS PostgreSQL

1. **RDS** → **Databases** → **Create database**
2. **Creation method**: Standard create
3. **Engine**: PostgreSQL → versi **15.x**
4. **Template**: Production
5. **DB instance identifier**: `stockmaster-db`
6. **Master username**: `stockmaster_admin`
7. **Credentials**: Self managed → buat password kuat (catat!)
8. **Instance class**: `db.t3.small`
9. **Storage**:
   - Type: **gp3** | Allocated: **20 GB**
   - **Enable storage autoscaling**: ✅ Max **100 GB**
10. **Availability**: **Multi-AZ DB instance** ✅
11. **Connectivity**:
    - VPC: `stockmaster-vpc`
    - Subnet group: `stockmaster-db-subnet-group`
    - **Public access**: No
    - Security group: `stockmaster-rds-sg`
12. **Additional configuration**:
    - Initial database name: `stockmaster_prod`
    - Backup retention: **7 days**
13. Klik **Create database** → tunggu status **Available**

> [!NOTE]
> Catat **Endpoint** RDS setelah Available. Format: `stockmaster-db.xxxxxxx.us-west-2.rds.amazonaws.com`

---

### Langkah 10: Simpan Kredensial di Secrets Manager

1. **Secrets Manager** → **Store a new secret**
2. **Secret type**: Other type of secret
3. Key-value:

| Key | Value |
|-----|-------|
| `username` | `stockmaster_admin` |
| `password` | `<password RDS kamu>` |

4. **Secret name**: `stockmaster-db-secret`
5. Klik **Next** → **Next** → **Store**

---

## BAGIAN 3 — EFS

### Langkah 11: Buat EFS File System

1. **EFS** → **Create file system** → **Customize**
2. **Name**: `stockmaster-efs`
3. **Performance mode**: General Purpose
4. **Throughput mode**: Elastic
5. **Lifecycle management**: Aktifkan (transition 30 days)
6. **Next** → **Network**:
   - VPC: `stockmaster-vpc`
   - Mount targets:
     - `us-west-2a` → `stockmaster-private-2a` → SG `stockmaster-efs-sg`
     - `us-west-2b` → `stockmaster-private-2b` → SG `stockmaster-efs-sg`
7. Klik **Next** → **Create**

---

### Langkah 12: Buat 2 EFS Access Points

Pilih `stockmaster-efs` → tab **Access points** → **Create access point**

**Access Point 1:**
- **Name**: `stockmaster-ap-exports`
- **Root directory path**: `/exports`
- **POSIX user**: UID `1001`, GID `1001`
- **Root dir creation**: Owner UID `1001`, GID `1001`, Permissions `0755`

**Access Point 2:**
- **Name**: `stockmaster-ap-uploads`
- **Root directory path**: `/uploads`
- **POSIX user**: UID `1001`, GID `1001`
- **Root dir creation**: Owner UID `1001`, GID `1001`, Permissions `0755`

---

## BAGIAN 4 — S3

### Langkah 13: Buat S3 Bucket Backup

1. **S3** → **Create bucket**
2. **Name**: `stockmaster-backup-<studentid>`
3. **Region**: us-west-2
4. Block Public Access: **centang semua** (private)
5. **Versioning**: Enable ✅
6. Klik **Create bucket**
7. Tab **Management** → **Create lifecycle rule**:
   - Rule name: `stockmaster-backup-lifecycle`
   - Scope: Apply to all objects
   - Transition to **Glacier**: after **90 days**
   - **Expiration**: after **365 days**
8. Tab **Permissions** → **Bucket policy**:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {"Service": "ec2.amazonaws.com"},
    "Action": ["s3:PutObject","s3:GetObject"],
    "Resource": "arn:aws:s3:::stockmaster-backup-<studentid>/*"
  }]
}
```

---

### Langkah 14: Buat S3 Bucket Static

1. **Create bucket**
2. **Name**: `stockmaster-static-<studentid>`
3. **Region**: us-west-2
4. Block Public Access: **Uncheck** semua (public untuk static website)
5. Centang konfirmasi → **Create bucket**
6. Tab **Properties** → **Static website hosting** → **Enable**:
   - Index document: `index.html`
7. Tab **Permissions** → **CORS**:

```json
[{
  "AllowedHeaders": ["*"],
  "AllowedMethods": ["GET","POST","PUT"],
  "AllowedOrigins": ["http://stockmaster-<studentid>.us-west-2.elasticbeanstalk.com"],
  "MaxAgeSeconds": 3000
}]
```

---

## BAGIAN 5 — SNS & SQS

### Langkah 15: Buat SNS Topic

1. **SNS** → **Topics** → **Create topic**
2. **Type**: Standard
3. **Name**: `stockmaster-alerts-topic`
4. **Display name**: `StockMaster Alerts`
5. Klik **Create topic** → catat **Topic ARN**

### Langkah 16: Buat Subscription Email

1. Di topic → **Create subscription**
2. **Protocol**: Email
3. **Endpoint**: email kamu
4. Klik **Create** → buka email → klik **Confirm subscription**

---

### Langkah 17: Buat SQS DLQ

1. **SQS** → **Create queue**
2. **Type**: Standard
3. **Name**: `stockmaster-dlq`
4. Default semua → **Create queue** → catat **ARN**

### Langkah 18: Buat SQS Queue Utama

1. **Create queue**
2. **Type**: Standard
3. **Name**: `stockmaster-inventory-queue`
4. **Configuration**:
   - Visibility timeout: **30 seconds**
   - Message retention: **4 days** (345600 seconds)
   - Receive message wait time: **0 seconds**
5. **Dead-letter queue** → Enable:
   - ARN: pilih `stockmaster-dlq`
   - **Maximum receives**: `3`
6. Klik **Create queue** → catat **Queue URL**

---

## BAGIAN 6 — DYNAMODB

### Langkah 19: Buat DynamoDB Table

1. **DynamoDB** → **Tables** → **Create table**
2. **Table name**: `stockmaster-audit-log`
3. **Partition key**: `auditId` (String)
4. **Sort key**: `timestamp` (Number)
5. **Capacity mode**: **On-demand**
6. **Tags**:
   - `Environment` = `Production`
   - `Application` = `StockMaster`
7. Klik **Create table**

### Langkah 20: Tambah Global Secondary Index (GSI)

1. Pilih tabel → tab **Indexes** → **Create index**
2. **Index name**: `ActionTimestampIndex`
3. **Partition key**: `action` (String)
4. **Sort key**: `timestamp` (Number)
5. **Projection**: ALL
6. Klik **Create index**

### Langkah 21: Aktifkan Point-in-Time Recovery

1. Tab **Backups** → **Edit**
2. **Point-in-time recovery (PITR)**: Enable ✅
3. Klik **Save**

---

## BAGIAN 7 — ELASTIC BEANSTALK

### Langkah 22: Package Aplikasi

Buka PowerShell di `F:\Alfi\AWS\stockmaster-main\`:

```powershell
cd F:\Alfi\AWS\stockmaster-main
npm install

# Buat ZIP tanpa node_modules
$src = Get-ChildItem -Path . | Where-Object { $_.Name -ne "node_modules" -and $_.Name -ne ".git" }
Compress-Archive -Path $src.FullName -DestinationPath ..\stockmaster-deploy.zip -Force
Write-Host "ZIP created: ..\stockmaster-deploy.zip"
```

---

### Langkah 23: Buat EB Application

1. **Elastic Beanstalk** → **Applications** → **Create application**
2. **Application name**: `StockMaster-Inventory`
3. **Description**: `Traditional Inventory Management System`
4. Klik **Create**

---

### Langkah 24: Buat EB Environment

1. Di aplikasi → **Create environment**
2. **Environment tier**: Web server environment
3. **Environment name**: `stockmaster-prod`
4. **Domain**: `stockmaster-<studentid>`
5. **Platform**: Node.js | Node.js 20 on 64bit Amazon Linux 2023
6. **Application code**: Upload your code → pilih `stockmaster-deploy.zip`
7. **Version label**: `v1.0.0`
8. **Preset**: Custom configuration → **Next**

---

### Langkah 25: Service Access

1. **Service role**: `aws-elasticbeanstalk-service-role`
2. **EC2 key pair**: (kosongkan)
3. **EC2 instance profile**: `LabInstanceProfile`
4. **Next**

---

### Langkah 26: Networking

1. **VPC**: `stockmaster-vpc`
2. **Public IP**: Enable ✅
3. **Instance subnets**: `stockmaster-public-2a` dan `stockmaster-public-2b`
4. **Next**

---

### Langkah 27: Instance & Security

1. **Root volume**: General Purpose SSD, 20 GB
2. **EC2 Security groups**: `stockmaster-eb-sg`
3. **Next**

---

### Langkah 28: Scaling & Load Balancer

1. **Environment type**: Load balanced
2. **Load balancer type**: Application Load Balancer
3. **Load balancer SG**: `stockmaster-alb-sg`
4. **Listeners**:
   - HTTP port 80 → instance port 80
   - HTTPS port 443 → HTTP port 80 (optional)
5. **Capacity**:
   - Min: **2** | Max: **6**
   - AZ: `us-west-2a` dan `us-west-2b`
6. **Scaling triggers**:
   - Metric: **CPUUtilization**
   - Period: **5 minutes**
   - Threshold: **70%**
   - Scale up: add **2** instances
   - Scale down: remove **1** instance
7. **Next**

---

### Langkah 29: Environment Variables

Di **Environment properties** tambahkan semua variabel ini:

| Key | Value |
|-----|-------|
| `NODE_ENV` | `production` |
| `PORT` | `8080` |
| `DB_HOST` | `<endpoint RDS dari langkah 9>` |
| `DB_PORT` | `5432` |
| `DB_NAME` | `stockmaster_prod` |
| `DB_USER` | `stockmaster_admin` |
| `DB_PASSWORD` | `<password RDS kamu>` |
| `DB_SECRET_ID` | `stockmaster-db-secret` |
| `S3_BACKUP_BUCKET` | `stockmaster-backup-<studentid>` |
| `S3_STATIC_BUCKET` | `stockmaster-static-<studentid>` |
| `SQS_QUEUE_URL` | `<Queue URL dari langkah 18>` |
| `SNS_TOPIC_ARN` | `<Topic ARN dari langkah 15>` |
| `DYNAMODB_TABLE` | `stockmaster-audit-log` |
| `AWS_REGION` | `us-west-2` |

Klik **Next** → **Submit**

> [!WARNING]
> Tunggu status environment **Health: OK** (hijau). Proses ±10–15 menit.

---

## BAGIAN 8 — CLOUDWATCH

### Langkah 30: Buat CloudWatch Dashboard

1. **CloudWatch** → **Dashboards** → **Create dashboard**
2. **Name**: `StockMaster-v3-Dashboard`
3. Tambahkan 6 widget:

| Widget | Namespace | Metrics |
|--------|-----------|---------|
| Application Metrics | `AWS/ElasticBeanstalk` | EnvironmentHealth, ApplicationRequestsTotal, ApplicationRequests5xx, ApplicationRequests4xx |
| Database Metrics | `AWS/RDS` | CPUUtilization, DatabaseConnections, FreeStorageSpace, ReadIOPS, WriteIOPS |
| ELB Metrics | `AWS/ApplicationELB` | RequestCount, TargetResponseTime, HTTPCode_Target_4XX_Count, HTTPCode_Target_5XX_Count |
| SQS Metrics | `AWS/SQS` | ApproximateNumberOfMessagesVisible, ApproximateAgeOfOldestMessage, NumberOfMessagesSent, NumberOfMessagesReceived |
| SNS Metrics | `AWS/SNS` | NumberOfMessagesPublished, NumberOfNotificationsDelivered, NumberOfNotificationsFailed |
| Business Metrics | `StockMaster/Custom` | InventoryUpdateProcessed, AuditLogsCreated, NotificationsSent, ProductsTracked |

4. Klik **Save dashboard**

---

### Langkah 31: Buat 5 CloudWatch Alarms

**Buka Alarms → Create alarm** (ulangi 5x):

| Nama Alarm | Namespace | Metric | Threshold | Periode |
|-----------|-----------|--------|-----------|---------|
| `stockmaster-high-error-rate` | AWS/ElasticBeanstalk | ApplicationRequests5xx | > 5% | 5 min |
| `stockmaster-db-high-cpu` | AWS/RDS | CPUUtilization | > 80% | 5 min |
| `stockmaster-low-storage` | AWS/RDS | FreeStorageSpace | < 20% | 10 min |
| `stockmaster-sqs-depth` | AWS/SQS | ApproximateNumberOfMessagesVisible | > 100 | 5 min |
| `stockmaster-dynamo-throttle` | AWS/DynamoDB | ThrottledRequests | > 10 | 1 min |

Setiap alarm → **Notification**: kirim ke `stockmaster-alerts-topic`

---

## BAGIAN 9 — TESTING & VERIFICATION

### Langkah 32: Test Akses Aplikasi

```
http://stockmaster-<studentid>.us-west-2.elasticbeanstalk.com
```
Harus muncul halaman frontend StockMaster.

### Langkah 33: Test Health Endpoint

```
GET /health
```
Expected response:
```json
{
  "status": "OK",
  "services": {
    "database": "Connected",
    "aws": "IAM Role (auto)"
  }
}
```

### Langkah 34: Test Login

```json
POST /api/users/login
{"username": "admin", "password": "Admin123!"}
```
Simpan `token` JWT dari response untuk request berikutnya.

### Langkah 35: Test CRUD Produk (gunakan token dari login)

```
GET  /api/products          --> list semua produk
POST /api/products          --> buat produk baru (+ upload gambar ke S3)
PUT  /api/products/:id      --> update produk
DELETE /api/products/:id    --> hapus produk
```

### Langkah 36: Test Stock Adjustment + SNS Alert

```json
POST /api/stock/adjust
{
  "product_id": 1,
  "adjustment": -20,
  "reason": "Test low stock alert",
  "type": "OUT"
}
```
Jika stok turun di bawah 10 → email alert masuk via SNS ✅

### Langkah 37: Verifikasi Integrasi AWS

| Layanan | Cara Verifikasi |
|---------|----------------|
| **EFS** | Cek file upload tersimpan di mount `/uploads` |
| **S3** | Cek gambar produk muncul di bucket `stockmaster-static-<studentid>` |
| **SQS** | Cek pesan masuk di `stockmaster-inventory-queue` |
| **DynamoDB** | Cek tabel `stockmaster-audit-log` berisi log aktivitas |
| **CloudWatch** | Cek log group `/aws/elasticbeanstalk/stockmaster-prod/...` |

### Langkah 38: Disaster Recovery Test

1. **Backup test**: Verifikasi S3 backup bucket menerima file
2. **RDS Failover**: Reboot RDS dengan failover → verifikasi koneksi pulih otomatis
3. **Restore test**: Verifikasi restore dari RDS snapshot

---

## Checklist Akhir

**Networking:**
- [ ] VPC `stockmaster-vpc` (10.180.0.0/16), DNS enabled
- [ ] 2 public subnets: 10.180.1.0/24 (2a), 10.180.2.0/24 (2b)
- [ ] 2 private subnets: 10.180.10.0/24 (2a), 10.180.11.0/24 (2b)
- [ ] Internet Gateway `stockmaster-igw` attached ke VPC
- [ ] NAT Gateway `stockmaster-nat` di public subnet, Elastic IP dialokasikan
- [ ] Route table public → IGW | Route table private → NAT
- [ ] SG: `stockmaster-alb-sg` (80,443 from 0.0.0.0/0)
- [ ] SG: `stockmaster-eb-sg` (80,3000 from ALB-SG; 22 from VPC)
- [ ] SG: `stockmaster-rds-sg` (5432 from EB-SG)
- [ ] SG: `stockmaster-efs-sg` (2049 from EB-SG)

**Database:**
- [ ] DB Subnet Group `stockmaster-db-subnet-group` (private subnets)
- [ ] RDS `stockmaster-db` PostgreSQL 15, db.t3.small, Multi-AZ, gp3 20GB
- [ ] Secret `stockmaster-db-secret` di Secrets Manager

**Storage:**
- [ ] EFS `stockmaster-efs` + mount targets di kedua private subnet
- [ ] EFS AP `stockmaster-ap-exports` (/exports, POSIX 1001:1001, 0755)
- [ ] EFS AP `stockmaster-ap-uploads` (/uploads, POSIX 1001:1001, 0755)
- [ ] S3 `stockmaster-backup-<id>`: versioning + lifecycle (Glacier 90d, expire 365d)
- [ ] S3 `stockmaster-static-<id>`: static website enabled + CORS dikonfigurasi

**Messaging:**
- [ ] SNS topic `stockmaster-alerts-topic` + email subscription confirmed
- [ ] SQS DLQ `stockmaster-dlq`
- [ ] SQS `stockmaster-inventory-queue` (vis 30s, retention 4d, DLQ max 3)
- [ ] DynamoDB `stockmaster-audit-log` (on-demand, GSI ActionTimestampIndex, PITR on)
- [ ] Tags DynamoDB: Environment=Production, Application=StockMaster

**Deployment:**
- [ ] EB Application: `StockMaster-Inventory`
- [ ] EB Environment: `stockmaster-prod`, Node.js 20, t3.small
- [ ] ALB dengan SG `stockmaster-alb-sg`, listener HTTP 80 + HTTPS 443
- [ ] Auto scaling: CPU 70%, min 2 max 6, scale up +2 scale down -1
- [ ] Semua 14 environment variables diset
- [ ] `/health` → status OK + database Connected

**Monitoring:**
- [ ] Dashboard `StockMaster-v3-Dashboard` (6 widget)
- [ ] 5 CloudWatch Alarms → notifikasi ke SNS topic

**Testing:**
- [ ] Aplikasi accessible via URL publik EB
- [ ] Login admin berhasil (admin / Admin123!)
- [ ] CRUD produk berfungsi
- [ ] Upload gambar → S3 tersimpan
- [ ] Stock adjustment → SNS alert email masuk
- [ ] Audit log → DynamoDB tercatat
- [ ] RDS Multi-AZ failover test berhasil
