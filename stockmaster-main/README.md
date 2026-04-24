# stockmaster
StockMaster Inventory Management System

## Overview
StockMaster is a traditional, EC2-based inventory management system built using Node.js, PostgreSQL, and AWS services. This system provides comprehensive inventory tracking, stock management, and reporting capabilities for retail businesses.

## Install Dependencies
```bash
npm install
```

## Environment Variables
```bash
NODE_ENV=development 
DB_HOST=localhost 
DB_PORT=5432 
DB_NAME=stockmaster_dev 
DB_USER=postgres 
DB_PASSWORD=yourpassword 
AWS_ACCESS_KEY_ID=your_access_key 
AWS_SECRET_ACCESS_KEY=your_secret_key 
AWS_SESSION_TOKEN = your_session_token 
AWS_REGION=us-west-2 
S3_BACKUP_BUCKET=stockmaster-backup-test 
S3_STATIC_BUCKET=stockmaster-static-test 
SQS_QUEUE_URL=https://sqs.us-west-2.amazonaws.com/your-account/stockmaster-inventory-queue 
SNS_TOPIC_ARN=arn:aws:sns:us-west-2:your-account:stockmaster-alerts-topic 
DYNAMODB_TABLE=stockmaster-audit-log
```

## Run database migrations
```bash
npm run db:migrate
```

## Seed initial data
```bash
npm run db:seed
```

## Start the application
```bash
npm start

The application will be available at http://yoururl:3000
```

## 🔧 API Documentation
### BASE URL
```bash
http://localhost:3000
```

### Authentication
Login
```bash

```
