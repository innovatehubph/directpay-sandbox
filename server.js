import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import QRCode from 'qrcode';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3050;

// ============================================================================
// Simple JSON File Database
// ============================================================================

const DB_PATH = join(__dirname, 'sandbox-data.json');

function loadDB() {
  if (existsSync(DB_PATH)) {
    try {
      return JSON.parse(readFileSync(DB_PATH, 'utf8'));
    } catch {
      console.log('[Sandbox] Creating new database');
    }
  }
  return { credentials: [], sessions: [], transactions: [], webhookLogs: [], dashboardSessions: [] };
}

function saveDB(data) {
  writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

let db = loadDB();
if (!db.dashboardSessions) db.dashboardSessions = [];
setInterval(() => saveDB(db), 30000);

// Middleware
app.use(cors({ origin: true, credentials: true, exposedHeaders: ['Set-Cookie'] }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/static', express.static(join(__dirname, 'public')));

// Serve static assets
app.get('/logo.png', (req, res) => res.sendFile(join(__dirname, 'logo.png')));
app.get('/favicon.ico', (req, res) => res.sendFile(join(__dirname, 'favicon.ico')));
app.get('/favicon-32x32.png', (req, res) => res.sendFile(join(__dirname, 'favicon-32x32.png')));
app.get('/apple-touch-icon.png', (req, res) => res.sendFile(join(__dirname, 'apple-touch-icon.png')));

// Demo casino cashier page
app.get('/demo/casino', (req, res) => res.sendFile(join(__dirname, 'casino-demo.html')));

app.use((req, res, next) => {
  if (!req.path.startsWith('/static') && !req.path.includes('favicon') && req.path !== '/logo.png') {
    console.log(`[Sandbox] ${req.method} ${req.path}`);
  }
  next();
});

// ============================================================================
// Helper Functions
// ============================================================================

function generateRandomString(length, charset = 'alphanumeric') {
  const charsets = {
    alphanumeric: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    hex: '0123456789abcdef',
    numeric: '0123456789'
  };
  const chars = charsets[charset] || charsets.alphanumeric;
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

function generateTransactionId(prefix = 'AQ') {
  const now = new Date();
  const dateStr = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const random = generateRandomString(4, 'numeric');
  return `${prefix}${dateStr}${random}`;
}

function generateCashInId() {
  return Math.floor(1000000000000000 + Math.random() * 9000000000000000).toString();
}

function generateQRPHRaw(amount, transactionId) {
  const merchantId = 'TESTPHM1XXX';
  const shopId = '7771480000001' + generateRandomString(3, 'numeric');
  return `00020101021228760011ph.ppmi.p2m0111${merchantId}0315${shopId}041${transactionId}05030015204601653036085406${amount.toFixed(2)}5802PH5910DirectPay6006Manila62180014ph.allbank.p2m88310012ph.ppmi.qrph0111${merchantId}6304ABCD`;
}

function findCredential(username, password) {
  return db.credentials.find(c => c.username === username && c.password === password);
}

function findCredentialByUsername(username) {
  return db.credentials.find(c => c.username === username);
}

function findCredentialById(id) {
  return db.credentials.find(c => c.id === id);
}

function findSession(token) {
  const session = db.sessions.find(s => s.token === token && new Date(s.expiresAt) > new Date());
  if (session) {
    const credential = findCredentialById(session.credentialId);
    return { ...session, ...credential };
  }
  return null;
}

function findDashboardSession(token) {
  const session = db.dashboardSessions.find(s => s.token === token && new Date(s.expiresAt) > new Date());
  if (session) {
    return findCredentialById(session.credentialId);
  }
  return null;
}

function findTransaction(transactionId) {
  return db.transactions.find(t => t.transactionId === transactionId);
}

function findTransactionByCashInId(cashInId) {
  return db.transactions.find(t => t.cashInId === cashInId);
}

function findTransactionByHash(hash) {
  return db.transactions.find(t => t.payoutHash === hash);
}

function validateToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return findSession(authHeader.substring(7));
}

function getDashboardUser(req) {
  const token = req.cookies?.dashboard_token || req.headers['x-dashboard-token'];
  if (!token) return null;
  return findDashboardSession(token);
}

async function sendWebhook(webhookUrl, payload) {
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'DirectPay-Sandbox-Webhook/1.0',
        'X-DirectPay-Signature': `sha256=${crypto.createHmac('sha256', 'sandbox-secret').update(JSON.stringify(payload)).digest('hex')}`
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000)
    });
    return { status: response.status, body: await response.text() };
  } catch (error) {
    console.error('[Webhook] Error:', error.message);
    return { status: 0, body: error.message };
  }
}

// Cookie parser middleware
app.use((req, res, next) => {
  req.cookies = {};
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    cookieHeader.split(';').forEach(cookie => {
      const [name, value] = cookie.trim().split('=');
      req.cookies[name] = value;
    });
  }
  next();
});

// ============================================================================
// HTML Templates
// ============================================================================

const baseHead = (title, extra = '') => `
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} - DirectPay Sandbox</title>
  <meta name="description" content="DirectPay Sandbox Merchant Dashboard">
  <meta name="robots" content="noindex, nofollow">
  <link rel="icon" type="image/x-icon" href="/favicon.ico">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <meta name="theme-color" content="#0a1628">
  <script src="https://cdn.tailwindcss.com"></script>
  <script>tailwind.config={darkMode:'class',theme:{extend:{colors:{navy:'#0a1628',primary:'#3b82f6',accent:'#8b5cf6'}}}}</script>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
    *{font-family:'Inter',system-ui,sans-serif}
    .gradient-bg{background:linear-gradient(135deg,#0a1628 0%,#1e293b 50%,#0f172a 100%)}
    .glass{background:rgba(255,255,255,0.05);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,0.1)}
    .btn-primary{background:linear-gradient(135deg,#3b82f6,#8b5cf6)}
    .btn-primary:hover{background:linear-gradient(135deg,#2563eb,#7c3aed)}
    .sidebar-link{transition:all 0.2s}
    .sidebar-link:hover,.sidebar-link.active{background:rgba(59,130,246,0.2);border-left:3px solid #3b82f6}
  </style>
  ${extra}
`;

// ============================================================================
// LOGIN PAGE
// ============================================================================

app.get('/', (req, res) => {
  const user = getDashboardUser(req);
  if (user) {
    return res.redirect('/dashboard');
  }
  
  res.send(`<!DOCTYPE html>
<html lang="en" class="dark">
<head>${baseHead('Login')}</head>
<body class="gradient-bg min-h-screen flex items-center justify-center p-4">
  <div class="w-full max-w-md">
    <div class="text-center mb-8">
      <img src="/logo.png" alt="DirectPay" class="w-24 h-24 mx-auto mb-4 object-contain drop-shadow-lg">
      <h1 class="text-2xl font-bold text-white">DirectPay Sandbox</h1>
      <p class="text-white/60 text-sm mt-1">Merchant Dashboard</p>
      <span class="inline-block mt-3 px-3 py-1 bg-amber-500/20 text-amber-400 rounded-full text-xs font-semibold">🧪 TEST MODE</span>
    </div>
    
    <div class="glass rounded-2xl p-8">
      <form method="POST" action="/auth/login">
        <div class="mb-6">
          <label class="block text-white/60 text-sm mb-2">Username</label>
          <input type="text" name="username" required placeholder="test_xxxxxxxx"
            class="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white placeholder-white/30 focus:outline-none focus:border-primary">
        </div>
        <div class="mb-6">
          <label class="block text-white/60 text-sm mb-2">Password</label>
          <input type="password" name="password" required placeholder="••••••••••••••••"
            class="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white placeholder-white/30 focus:outline-none focus:border-primary">
        </div>
        <button type="submit" class="btn-primary w-full py-3 rounded-xl font-semibold text-white">
          Sign In
        </button>
      </form>
      
      ${req.query.error ? `<div class="mt-4 p-3 bg-red-500/20 border border-red-500/30 rounded-lg text-red-400 text-sm text-center">${req.query.error}</div>` : ''}
    </div>
    
    <p class="text-center text-white/40 text-sm mt-6">
      Need credentials? Contact your administrator.
    </p>
  </div>
</body>
</html>`);
});

// Login handler
app.post('/auth/login', (req, res) => {
  const { username, password } = req.body;
  const credential = findCredential(username, password);
  
  if (!credential) {
    return res.redirect('/?error=Invalid+credentials');
  }
  
  // Create dashboard session
  const token = generateRandomString(64, 'hex');
  db.dashboardSessions.push({
    token,
    credentialId: credential.id,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() // 24 hours
  });
  saveDB(db);
  
  res.setHeader('Set-Cookie', `dashboard_token=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`);
  res.redirect('/dashboard');
});

// Logout
app.get('/auth/logout', (req, res) => {
  const token = req.cookies?.dashboard_token;
  if (token) {
    db.dashboardSessions = db.dashboardSessions.filter(s => s.token !== token);
    saveDB(db);
  }
  res.setHeader('Set-Cookie', 'dashboard_token=; Path=/; HttpOnly; Max-Age=0');
  res.redirect('/');
});

// ============================================================================
// DASHBOARD LAYOUT
// ============================================================================

const dashboardLayout = (user, title, content, activeTab = 'dashboard') => `<!DOCTYPE html>
<html lang="en" class="dark">
<head>${baseHead(title)}</head>
<body class="gradient-bg min-h-screen text-white">
  <div class="flex">
    <!-- Sidebar -->
    <aside class="w-64 min-h-screen glass border-r border-white/10 fixed left-0 top-0 hidden lg:block">
      <div class="p-6 border-b border-white/10">
        <div class="flex items-center gap-3">
          <img src="/logo.png" alt="DirectPay" class="w-10 h-10 object-contain">
          <div>
            <div class="font-bold">DirectPay</div>
            <div class="text-xs text-white/60">Sandbox Dashboard</div>
          </div>
        </div>
      </div>
      
      <nav class="p-4 space-y-1">
        <a href="/dashboard" class="sidebar-link flex items-center gap-3 px-4 py-3 rounded-lg text-sm ${activeTab === 'dashboard' ? 'active' : 'text-white/70'}">
          <span>📊</span> Dashboard
        </a>
        <a href="/dashboard/transactions" class="sidebar-link flex items-center gap-3 px-4 py-3 rounded-lg text-sm ${activeTab === 'transactions' ? 'active' : 'text-white/70'}">
          <span>💳</span> Transactions
        </a>
        <a href="/dashboard/webhooks" class="sidebar-link flex items-center gap-3 px-4 py-3 rounded-lg text-sm ${activeTab === 'webhooks' ? 'active' : 'text-white/70'}">
          <span>📡</span> Webhook Logs
        </a>
        <a href="/dashboard/settings" class="sidebar-link flex items-center gap-3 px-4 py-3 rounded-lg text-sm ${activeTab === 'settings' ? 'active' : 'text-white/70'}">
          <span>⚙️</span> API Settings
        </a>
        <a href="/dashboard/docs" class="sidebar-link flex items-center gap-3 px-4 py-3 rounded-lg text-sm ${activeTab === 'docs' ? 'active' : 'text-white/70'}">
          <span>📚</span> Documentation
        </a>
      </nav>
      
      <div class="absolute bottom-0 left-0 right-0 p-4 border-t border-white/10">
        <div class="flex items-center justify-between">
          <div class="text-sm">
            <div class="text-white/60">Signed in as</div>
            <div class="font-medium">${user.username}</div>
          </div>
          <a href="/auth/logout" class="text-red-400 hover:text-red-300 text-sm">Logout</a>
        </div>
      </div>
    </aside>
    
    <!-- Mobile Header -->
    <header class="lg:hidden fixed top-0 left-0 right-0 glass border-b border-white/10 z-50">
      <div class="flex items-center justify-between px-4 py-3">
        <div class="flex items-center gap-3">
          <img src="/logo.png" alt="DirectPay" class="w-9 h-9 object-contain">
          <span class="font-bold">DirectPay</span>
        </div>
        <button onclick="document.getElementById('mobileMenu').classList.toggle('hidden')" class="p-2">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"/></svg>
        </button>
      </div>
      <nav id="mobileMenu" class="hidden border-t border-white/10 p-4 space-y-2">
        <a href="/dashboard" class="block px-4 py-2 rounded-lg ${activeTab === 'dashboard' ? 'bg-primary/20' : ''}">📊 Dashboard</a>
        <a href="/dashboard/transactions" class="block px-4 py-2 rounded-lg ${activeTab === 'transactions' ? 'bg-primary/20' : ''}">💳 Transactions</a>
        <a href="/dashboard/webhooks" class="block px-4 py-2 rounded-lg ${activeTab === 'webhooks' ? 'bg-primary/20' : ''}">📡 Webhooks</a>
        <a href="/dashboard/settings" class="block px-4 py-2 rounded-lg ${activeTab === 'settings' ? 'bg-primary/20' : ''}">⚙️ Settings</a>
        <a href="/auth/logout" class="block px-4 py-2 text-red-400">Logout</a>
      </nav>
    </header>
    
    <!-- Main Content -->
    <main class="flex-1 lg:ml-64 p-4 lg:p-8 pt-20 lg:pt-8">
      ${content}
    </main>
  </div>
</body>
</html>`;

// Dashboard middleware
const requireAuth = (req, res, next) => {
  const user = getDashboardUser(req);
  if (!user) {
    return res.redirect('/?error=Please+login');
  }
  req.dashboardUser = user;
  next();
};

// ============================================================================
// DASHBOARD PAGES
// ============================================================================

// Main Dashboard
app.get('/dashboard', requireAuth, (req, res) => {
  const user = req.dashboardUser;
  const userTxs = db.transactions.filter(t => t.credentialId === user.id);
  const stats = {
    balance: user.walletBalance,
    totalTx: userTxs.length,
    success: userTxs.filter(t => t.status === 'SUCCESS').length,
    pending: userTxs.filter(t => t.status === 'PENDING').length,
    failed: userTxs.filter(t => t.status === 'FAILED').length,
    totalVolume: userTxs.filter(t => t.status === 'SUCCESS').reduce((sum, t) => sum + t.amount, 0)
  };
  const recentTx = userTxs.slice(-5).reverse();
  
  const content = `
    <div class="mb-8">
      <h1 class="text-2xl font-bold">Dashboard</h1>
      <p class="text-white/60">Welcome back, ${user.username}</p>
    </div>
    
    <!-- Stats Grid -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
      <div class="glass rounded-xl p-6">
        <div class="text-white/60 text-sm mb-1">Wallet Balance</div>
        <div class="text-2xl font-bold text-green-400">₱${stats.balance.toLocaleString('en-PH', {minimumFractionDigits: 2})}</div>
      </div>
      <div class="glass rounded-xl p-6">
        <div class="text-white/60 text-sm mb-1">Total Volume</div>
        <div class="text-2xl font-bold">₱${stats.totalVolume.toLocaleString('en-PH', {minimumFractionDigits: 2})}</div>
      </div>
      <div class="glass rounded-xl p-6">
        <div class="text-white/60 text-sm mb-1">Transactions</div>
        <div class="text-2xl font-bold">${stats.totalTx}</div>
      </div>
      <div class="glass rounded-xl p-6">
        <div class="text-white/60 text-sm mb-1">Success Rate</div>
        <div class="text-2xl font-bold">${stats.totalTx > 0 ? Math.round((stats.success / stats.totalTx) * 100) : 0}%</div>
      </div>
    </div>
    
    <!-- Status Breakdown -->
    <div class="grid lg:grid-cols-3 gap-4 mb-8">
      <div class="glass rounded-xl p-4 flex items-center gap-4">
        <div class="w-12 h-12 bg-green-500/20 rounded-full flex items-center justify-center text-xl">✓</div>
        <div>
          <div class="text-2xl font-bold text-green-400">${stats.success}</div>
          <div class="text-white/60 text-sm">Successful</div>
        </div>
      </div>
      <div class="glass rounded-xl p-4 flex items-center gap-4">
        <div class="w-12 h-12 bg-amber-500/20 rounded-full flex items-center justify-center text-xl">⏳</div>
        <div>
          <div class="text-2xl font-bold text-amber-400">${stats.pending}</div>
          <div class="text-white/60 text-sm">Pending</div>
        </div>
      </div>
      <div class="glass rounded-xl p-4 flex items-center gap-4">
        <div class="w-12 h-12 bg-red-500/20 rounded-full flex items-center justify-center text-xl">✗</div>
        <div>
          <div class="text-2xl font-bold text-red-400">${stats.failed}</div>
          <div class="text-white/60 text-sm">Failed</div>
        </div>
      </div>
    </div>
    
    <!-- Recent Transactions -->
    <div class="glass rounded-xl p-6">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-lg font-semibold">Recent Transactions</h2>
        <a href="/dashboard/transactions" class="text-primary text-sm hover:underline">View All →</a>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-white/60 border-b border-white/10">
              <th class="text-left py-3 px-2">ID</th>
              <th class="text-left py-3 px-2">Type</th>
              <th class="text-right py-3 px-2">Amount</th>
              <th class="text-center py-3 px-2">Status</th>
              <th class="text-right py-3 px-2">Date</th>
            </tr>
          </thead>
          <tbody>
            ${recentTx.length > 0 ? recentTx.map(tx => `
              <tr class="border-b border-white/5">
                <td class="py-3 px-2 font-mono text-xs">${tx.transactionId}</td>
                <td class="py-3 px-2"><span class="px-2 py-1 rounded text-xs ${tx.type === 'cashin' ? 'bg-green-500/20 text-green-400' : 'bg-blue-500/20 text-blue-400'}">${tx.type === 'cashin' ? 'Cash In' : 'Payout'}</span></td>
                <td class="py-3 px-2 text-right font-medium">₱${tx.amount.toLocaleString('en-PH', {minimumFractionDigits: 2})}</td>
                <td class="py-3 px-2 text-center"><span class="px-2 py-1 rounded text-xs ${tx.status === 'SUCCESS' ? 'bg-green-500/20 text-green-400' : tx.status === 'PENDING' ? 'bg-amber-500/20 text-amber-400' : 'bg-red-500/20 text-red-400'}">${tx.status}</span></td>
                <td class="py-3 px-2 text-right text-white/60">${new Date(tx.createdAt).toLocaleDateString()}</td>
              </tr>
            `).join('') : '<tr><td colspan="5" class="py-8 text-center text-white/40">No transactions yet</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;
  
  res.send(dashboardLayout(user, 'Dashboard', content, 'dashboard'));
});

// Transactions Page
app.get('/dashboard/transactions', requireAuth, (req, res) => {
  const user = req.dashboardUser;
  const userTxs = db.transactions.filter(t => t.credentialId === user.id).reverse();
  
  const content = `
    <div class="mb-8">
      <h1 class="text-2xl font-bold">Transactions</h1>
      <p class="text-white/60">View all your test transactions</p>
    </div>
    
    <div class="glass rounded-xl p-6">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-white/60 border-b border-white/10">
              <th class="text-left py-3 px-2">Transaction ID</th>
              <th class="text-left py-3 px-2">Type</th>
              <th class="text-right py-3 px-2">Amount</th>
              <th class="text-center py-3 px-2">Status</th>
              <th class="text-left py-3 px-2 hidden lg:table-cell">Reference</th>
              <th class="text-right py-3 px-2">Date</th>
              <th class="text-right py-3 px-2">Action</th>
            </tr>
          </thead>
          <tbody>
            ${userTxs.length > 0 ? userTxs.map(tx => `
              <tr class="border-b border-white/5 hover:bg-white/5">
                <td class="py-3 px-2 font-mono text-xs">${tx.transactionId}</td>
                <td class="py-3 px-2"><span class="px-2 py-1 rounded text-xs ${tx.type === 'cashin' ? 'bg-green-500/20 text-green-400' : 'bg-blue-500/20 text-blue-400'}">${tx.type === 'cashin' ? '↓ Cash In' : '↑ Payout'}</span></td>
                <td class="py-3 px-2 text-right font-medium">₱${tx.amount.toLocaleString('en-PH', {minimumFractionDigits: 2})}</td>
                <td class="py-3 px-2 text-center"><span class="px-2 py-1 rounded text-xs ${tx.status === 'SUCCESS' ? 'bg-green-500/20 text-green-400' : tx.status === 'PENDING' ? 'bg-amber-500/20 text-amber-400' : 'bg-red-500/20 text-red-400'}">${tx.status}</span></td>
                <td class="py-3 px-2 text-white/60 text-xs hidden lg:table-cell">${tx.merchantReference || '-'}</td>
                <td class="py-3 px-2 text-right text-white/60 text-xs">${new Date(tx.createdAt).toLocaleString()}</td>
                <td class="py-3 px-2 text-right">
                  ${tx.status === 'PENDING' && tx.type === 'cashin' && tx.cashInId ? `<a href="/api/cash_in/${tx.cashInId}" target="_blank" class="text-primary hover:underline text-xs">Pay →</a>` : '-'}
                </td>
              </tr>
            `).join('') : '<tr><td colspan="7" class="py-8 text-center text-white/40">No transactions yet. Create a payment via the API to see it here.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;
  
  res.send(dashboardLayout(user, 'Transactions', content, 'transactions'));
});

// Webhooks Page
app.get('/dashboard/webhooks', requireAuth, (req, res) => {
  const user = req.dashboardUser;
  const userTxIds = db.transactions.filter(t => t.credentialId === user.id).map(t => t.id);
  const userWebhooks = db.webhookLogs.filter(w => userTxIds.includes(w.transactionId)).slice(-50).reverse();
  
  const content = `
    <div class="mb-8">
      <h1 class="text-2xl font-bold">Webhook Logs</h1>
      <p class="text-white/60">View webhook delivery history</p>
    </div>
    
    <div class="glass rounded-xl p-6">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-white/60 border-b border-white/10">
              <th class="text-left py-3 px-2">Time</th>
              <th class="text-left py-3 px-2">URL</th>
              <th class="text-center py-3 px-2">Status</th>
              <th class="text-left py-3 px-2">Response</th>
            </tr>
          </thead>
          <tbody>
            ${userWebhooks.length > 0 ? userWebhooks.map(w => `
              <tr class="border-b border-white/5">
                <td class="py-3 px-2 text-xs text-white/60">${new Date(w.sentAt).toLocaleString()}</td>
                <td class="py-3 px-2 font-mono text-xs truncate max-w-[200px]">${w.webhookUrl}</td>
                <td class="py-3 px-2 text-center"><span class="px-2 py-1 rounded text-xs ${w.responseStatus >= 200 && w.responseStatus < 300 ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}">${w.responseStatus || 'Error'}</span></td>
                <td class="py-3 px-2 text-xs text-white/60 truncate max-w-[200px]">${w.responseBody?.substring(0, 50) || '-'}</td>
              </tr>
            `).join('') : '<tr><td colspan="4" class="py-8 text-center text-white/40">No webhooks sent yet</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;
  
  res.send(dashboardLayout(user, 'Webhook Logs', content, 'webhooks'));
});

// Settings Page
app.get('/dashboard/settings', requireAuth, (req, res) => {
  const user = req.dashboardUser;
  
  const content = `
    <div class="mb-8">
      <h1 class="text-2xl font-bold">API Settings</h1>
      <p class="text-white/60">Your sandbox API credentials</p>
    </div>
    
    <div class="glass rounded-xl p-6 mb-6">
      <h2 class="text-lg font-semibold mb-4">API Credentials</h2>
      <div class="space-y-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between p-4 bg-white/5 rounded-lg">
          <div>
            <div class="text-white/60 text-sm">Base URL</div>
            <code class="text-sm">https://sandbox.directpayph.com/api</code>
          </div>
          <button onclick="navigator.clipboard.writeText('https://sandbox.directpayph.com/api')" class="mt-2 lg:mt-0 text-primary text-sm hover:underline">Copy</button>
        </div>
        <div class="flex flex-col lg:flex-row lg:items-center justify-between p-4 bg-white/5 rounded-lg">
          <div>
            <div class="text-white/60 text-sm">Username</div>
            <code class="text-sm">${user.username}</code>
          </div>
          <button onclick="navigator.clipboard.writeText('${user.username}')" class="mt-2 lg:mt-0 text-primary text-sm hover:underline">Copy</button>
        </div>
        <div class="flex flex-col lg:flex-row lg:items-center justify-between p-4 bg-white/5 rounded-lg">
          <div>
            <div class="text-white/60 text-sm">Password</div>
            <code class="text-sm">${user.password}</code>
          </div>
          <button onclick="navigator.clipboard.writeText('${user.password}')" class="mt-2 lg:mt-0 text-primary text-sm hover:underline">Copy</button>
        </div>
        <div class="flex flex-col lg:flex-row lg:items-center justify-between p-4 bg-white/5 rounded-lg">
          <div>
            <div class="text-white/60 text-sm">Merchant ID (AES IV)</div>
            <code class="text-sm">${user.merchantId}</code>
          </div>
          <button onclick="navigator.clipboard.writeText('${user.merchantId}')" class="mt-2 lg:mt-0 text-primary text-sm hover:underline">Copy</button>
        </div>
        <div class="flex flex-col lg:flex-row lg:items-center justify-between p-4 bg-white/5 rounded-lg">
          <div>
            <div class="text-white/60 text-sm">Merchant Key (AES Secret)</div>
            <code class="text-sm">${user.merchantKey}</code>
          </div>
          <button onclick="navigator.clipboard.writeText('${user.merchantKey}')" class="mt-2 lg:mt-0 text-primary text-sm hover:underline">Copy</button>
        </div>
      </div>
    </div>
    
    <div class="glass rounded-xl p-6">
      <h2 class="text-lg font-semibold mb-4">Test Webhook</h2>
      <p class="text-white/60 text-sm mb-4">Send a test webhook to verify your endpoint</p>
      <div class="flex flex-col lg:flex-row gap-3">
        <input type="url" id="webhookUrl" placeholder="https://your-server.com/webhook" class="flex-1 bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white placeholder-white/30 focus:outline-none focus:border-primary">
        <button onclick="testWebhook()" class="btn-primary px-6 py-3 rounded-xl font-semibold">Send Test</button>
      </div>
      <div id="webhookResult" class="mt-4"></div>
    </div>
    
    <script>
      async function testWebhook() {
        const url = document.getElementById('webhookUrl').value;
        const result = document.getElementById('webhookResult');
        if (!url) { result.innerHTML = '<div class="text-amber-400">Enter a URL</div>'; return; }
        result.innerHTML = '<div class="text-white/60">Sending...</div>';
        try {
          const res = await fetch('/sandbox/webhook/trigger', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ webhook_url: url })
          });
          const data = await res.json();
          result.innerHTML = data.success 
            ? '<div class="text-green-400">✓ Webhook sent successfully (Status: ' + data.response_status + ')</div>'
            : '<div class="text-red-400">✗ Failed (Status: ' + data.response_status + ')</div>';
        } catch(e) { result.innerHTML = '<div class="text-red-400">Error: ' + e.message + '</div>'; }
      }
    </script>
  `;
  
  res.send(dashboardLayout(user, 'API Settings', content, 'settings'));
});

// Documentation redirect
app.get('/dashboard/docs', requireAuth, (req, res) => {
  res.redirect('https://directpayph.com/docs');
});

// ============================================================================
// PAYMENT PAGE
// ============================================================================

app.get('/api/cash_in/:cashInId', async (req, res) => {
  const tx = findTransactionByCashInId(req.params.cashInId);
  
  if (!tx) {
    return res.status(404).send(`<!DOCTYPE html><html><head><title>Not Found</title><link rel="icon" href="/favicon.ico"></head><body style="font-family:sans-serif;text-align:center;padding:50px;background:#1e1e2e;color:white;"><h1>Transaction Not Found</h1><p>This payment link is invalid or expired.</p></body></html>`);
  }
  
  // Generate QR code
  let qrCodeDataUrl = '';
  try {
    qrCodeDataUrl = await QRCode.toDataURL(tx.qrphRaw || `DIRECTPAY-SANDBOX:${tx.transactionId}:${tx.amount}`, {
      width: 200,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' }
    });
  } catch (e) {
    console.error('QR generation error:', e);
  }
  
  // For completed transactions, show success/fail page
  if (tx.status !== 'PENDING') {
    const isSuccess = tx.status === 'SUCCESS';
    return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>DirectPay - ${isSuccess ? 'Payment Successful' : 'Payment Failed'}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <link rel="icon" type="image/x-icon" href="/favicon.ico">
  <meta name="theme-color" content="${isSuccess ? '#059669' : '#dc2626'}">
  <style>
    *{margin:0;padding:0;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
    body{background:${isSuccess ? 'linear-gradient(180deg,#059669 0%,#047857 100%)' : 'linear-gradient(180deg,#dc2626 0%,#b91c1c 100%)'};min-height:100vh;display:flex;flex-direction:column}
    .header{background:rgba(0,0,0,0.2);padding:12px 16px;display:flex;align-items:center;justify-content:space-between}
    .header-title{color:white;font-size:18px;font-weight:600}
    .sandbox-badge{background:#fbbf24;color:#78350f;padding:4px 10px;border-radius:12px;font-size:11px;font-weight:600}
    .container{flex:1;display:flex;align-items:center;justify-content:center;padding:20px}
    .card{background:white;border-radius:24px;padding:40px;text-align:center;max-width:400px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,0.3)}
    .icon{font-size:80px;margin-bottom:20px}
    .title{font-size:24px;font-weight:700;color:#111;margin-bottom:8px}
    .subtitle{font-size:16px;color:#6b7280;margin-bottom:24px}
    .amount{font-size:36px;font-weight:800;color:${isSuccess ? '#059669' : '#dc2626'};margin-bottom:24px}
    .details{background:#f9fafb;border-radius:12px;padding:16px;margin-bottom:24px;text-align:left}
    .detail-row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #e5e7eb}
    .detail-row:last-child{border-bottom:none}
    .detail-label{color:#6b7280;font-size:14px}
    .detail-value{color:#111;font-size:14px;font-weight:600}
    .btn{display:block;width:100%;padding:16px;border:none;border-radius:12px;font-size:16px;font-weight:600;cursor:pointer;text-decoration:none;text-align:center;transition:transform 0.1s,opacity 0.1s}
    .btn:hover{opacity:0.9}
    .btn:active{transform:scale(0.98)}
    .btn-primary{background:${isSuccess ? 'linear-gradient(135deg,#059669,#047857)' : 'linear-gradient(135deg,#6b7280,#4b5563)'};color:white}
    .checkmark{width:80px;height:80px;border-radius:50%;background:${isSuccess ? '#059669' : '#dc2626'};margin:0 auto 20px;display:flex;align-items:center;justify-content:center}
    .checkmark svg{width:40px;height:40px;color:white}
    .countdown{color:#6b7280;font-size:12px;margin-top:16px}
  </style>
</head>
<body>
  <div class="header">
    <span class="header-title" style="display:flex;align-items:center;gap:8px">
      <img src="/logo.png" alt="DirectPay" style="width:28px;height:28px;object-fit:contain">
      DirectPay
    </span>
    <span class="sandbox-badge">🧪 SANDBOX</span>
  </div>
  <div class="container">
    <div class="card">
      <div class="checkmark">
        ${isSuccess 
          ? '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"/></svg>'
          : '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M6 18L18 6M6 6l12 12"/></svg>'
        }
      </div>
      <div class="title">${isSuccess ? 'Payment Successful!' : 'Payment Failed'}</div>
      <div class="subtitle">${isSuccess ? 'Your transaction has been completed' : 'The transaction could not be processed'}</div>
      <div class="amount">${isSuccess ? '+' : ''}PHP ${tx.amount.toLocaleString('en-PH', {minimumFractionDigits: 2})}</div>
      <div class="details">
        <div class="detail-row">
          <span class="detail-label">Reference</span>
          <span class="detail-value">${tx.transactionId}</span>
        </div>
        <div class="detail-row">
          <span class="detail-label">Date</span>
          <span class="detail-value">${new Date(tx.completedAt || tx.createdAt).toLocaleString()}</span>
        </div>
        ${tx.merchantReference ? `<div class="detail-row">
          <span class="detail-label">Order ID</span>
          <span class="detail-value">${tx.merchantReference}</span>
        </div>` : ''}
        <div class="detail-row">
          <span class="detail-label">Status</span>
          <span class="detail-value" style="color:${isSuccess ? '#059669' : '#dc2626'}">${tx.status}</span>
        </div>
      </div>
      ${tx.redirectUrl ? `
        <a href="${tx.redirectUrl}?status=${tx.status.toLowerCase()}&transactionId=${tx.transactionId}&amount=${tx.amount}" class="btn btn-primary">
          Return to Merchant
        </a>
        <div class="countdown">Redirecting in <span id="countdown">5</span> seconds...</div>
        <script>
          let count = 5;
          const countdown = document.getElementById('countdown');
          const timer = setInterval(() => {
            count--;
            countdown.textContent = count;
            if (count <= 0) {
              clearInterval(timer);
              window.location.href = '${tx.redirectUrl}?status=${tx.status.toLowerCase()}&transactionId=${tx.transactionId}&amount=${tx.amount}';
            }
          }, 1000);
        </script>
      ` : ''}
    </div>
  </div>
</body>
</html>`);
  }
  
  // Pending payment page with QR code
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>DirectPay - Pay PHP ${tx.amount.toLocaleString('en-PH', {minimumFractionDigits: 2})}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <link rel="icon" type="image/x-icon" href="/favicon.ico">
  <meta name="theme-color" content="#301a49">
  <style>
    *{margin:0;padding:0;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
    body{background:linear-gradient(180deg,#301a49 0%,#4a1a6b 100%);min-height:100vh}
    .header{background:#301a49;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid rgba(255,255,255,0.1)}
    .header-title{color:white;font-size:18px;font-weight:600;display:flex;align-items:center;gap:8px}
    .header-title img{width:28px;height:28px;border-radius:6px}
    .sandbox-badge{background:#fbbf24;color:#78350f;padding:4px 10px;border-radius:12px;font-size:11px;font-weight:600}
    .container{max-width:420px;margin:0 auto;padding:20px}
    .card{background:white;border-radius:20px;padding:24px;margin-bottom:16px;box-shadow:0 8px 32px rgba(0,0,0,0.2)}
    .merchant-info{display:flex;align-items:center;gap:12px;padding-bottom:16px;border-bottom:1px solid #f3f4f6;margin-bottom:16px}
    .merchant-logo{width:48px;height:48px;object-fit:contain;border-radius:8px}
    .merchant-name{font-weight:600;color:#111}
    .merchant-ref{font-size:12px;color:#6b7280}
    .amount-section{text-align:center;padding:16px 0}
    .amount-label{font-size:14px;color:#6b7280;margin-bottom:4px}
    .amount-value{font-size:32px;font-weight:800;color:#111}
    .qr-section{text-align:center;padding:20px 0;border-top:1px solid #f3f4f6}
    .qr-title{color:#374151;font-size:14px;margin-bottom:16px;font-weight:500}
    .qr-container{background:white;border-radius:16px;padding:16px;display:inline-block;box-shadow:0 4px 12px rgba(0,0,0,0.08);border:1px solid #e5e7eb}
    .qr-code{width:200px;height:200px;display:block}
    .qr-label{margin-top:12px;padding:8px 16px;background:#f0fdf4;border-radius:8px;display:inline-block}
    .qr-label-text{color:#059669;font-size:12px;font-weight:600}
    .timer{text-align:center;margin:16px 0;padding:12px;background:#fef3c7;border-radius:12px}
    .timer-text{color:#92400e;font-size:13px}
    .timer-value{font-weight:700}
    .divider{display:flex;align-items:center;margin:20px 0;color:#9ca3af;font-size:12px}
    .divider::before,.divider::after{content:'';flex:1;height:1px;background:#e5e7eb}
    .divider span{padding:0 12px}
    .sandbox-section{padding:16px;background:#f8fafc;border-radius:12px;border:2px dashed #e2e8f0}
    .sandbox-title{color:#64748b;font-size:13px;margin-bottom:12px;text-align:center;font-weight:500}
    .btn{display:block;width:100%;padding:14px;border:none;border-radius:12px;font-size:15px;font-weight:600;cursor:pointer;margin-bottom:10px;transition:all 0.2s}
    .btn:active{transform:scale(0.98)}
    .btn:disabled{opacity:0.6;cursor:not-allowed}
    .btn-success{background:linear-gradient(135deg,#059669,#047857);color:white;box-shadow:0 4px 12px rgba(5,150,105,0.3)}
    .btn-success:hover{box-shadow:0 6px 16px rgba(5,150,105,0.4)}
    .btn-danger{background:linear-gradient(135deg,#dc2626,#b91c1c);color:white;box-shadow:0 4px 12px rgba(220,38,38,0.3)}
    .btn-danger:hover{box-shadow:0 6px 16px rgba(220,38,38,0.4)}
    .footer{text-align:center;padding:16px;color:rgba(255,255,255,0.6);font-size:12px}
    .footer a{color:rgba(255,255,255,0.8)}
    .loading{display:none;align-items:center;justify-content:center;gap:8px;padding:20px}
    .spinner{width:24px;height:24px;border:3px solid #e5e7eb;border-top-color:#8b5cf6;border-radius:50%;animation:spin 1s linear infinite}
    @keyframes spin{to{transform:rotate(360deg)}}
  </style>
</head>
<body>
  <div class="header">
    <span class="header-title">
      <img src="/logo.png" alt="DirectPay">
      DirectPay
    </span>
    <span class="sandbox-badge">🧪 SANDBOX</span>
  </div>
  
  <div class="container">
    <div class="card">
      <div class="merchant-info">
        <img src="/logo.png" alt="DirectPay" class="merchant-logo" style="width:48px;height:48px;object-fit:contain;background:transparent;border-radius:8px;">
        <div>
          <div class="merchant-name">DirectPay Sandbox</div>
          <div class="merchant-ref">Ref: ${tx.transactionId}</div>
        </div>
      </div>
      
      <div class="amount-section">
        <div class="amount-label">Amount to Pay</div>
        <div class="amount-value">₱${tx.amount.toLocaleString('en-PH', {minimumFractionDigits: 2})}</div>
      </div>
      
      <div class="qr-section">
        <div class="qr-title">Scan with any QRPH-enabled app</div>
        <div class="qr-container">
          ${qrCodeDataUrl ? `<img src="${qrCodeDataUrl}" alt="QR Code" class="qr-code">` : '<div class="qr-code" style="display:flex;align-items:center;justify-content:center;background:#f3f4f6;border-radius:8px"><span style="color:#9ca3af">QR Code</span></div>'}
        </div>
        <div class="qr-label">
          <span class="qr-label-text">📱 GCash • Maya • BPI • BDO • UnionBank</span>
        </div>
      </div>
      
      <div class="timer">
        <span class="timer-text">⏱️ Payment expires in <span class="timer-value" id="timer">15:00</span></span>
      </div>
      
      <div class="divider"><span>SANDBOX MODE</span></div>
      
      <div class="sandbox-section" id="sandbox-buttons">
        <div class="sandbox-title">🧪 Simulate Payment Result</div>
        <button class="btn btn-success" onclick="simulate('complete')" id="successBtn">
          ✓ Pay Now (Simulate Success)
        </button>
        <button class="btn btn-danger" onclick="simulate('fail')" id="failBtn">
          ✗ Cancel (Simulate Failure)
        </button>
      </div>
      
      <div class="loading" id="loading">
        <div class="spinner"></div>
        <span style="color:#6b7280">Processing payment...</span>
      </div>
    </div>
    
    <div class="footer">
      Secured by <a href="https://directpayph.com">DirectPay</a> • ${tx.webhookUrl ? '✓ Webhook enabled' : ''}
    </div>
  </div>
  
  <script>
    // Timer countdown (15 minutes)
    let timeLeft = 15 * 60;
    const timerEl = document.getElementById('timer');
    const timerInterval = setInterval(() => {
      timeLeft--;
      const mins = Math.floor(timeLeft / 60);
      const secs = timeLeft % 60;
      timerEl.textContent = mins + ':' + (secs < 10 ? '0' : '') + secs;
      if (timeLeft <= 0) {
        clearInterval(timerInterval);
        simulate('fail');
      }
    }, 1000);
    
    async function simulate(action) {
      document.getElementById('sandbox-buttons').style.display = 'none';
      document.getElementById('loading').style.display = 'flex';
      
      try {
        const res = await fetch('/sandbox/simulate/' + action + '/${tx.transactionId}', { method: 'POST' });
        const data = await res.json();
        // Redirect to result page
        window.location.reload();
      } catch(e) {
        alert('Error: ' + e.message);
        window.location.reload();
      }
    }
  </script>
</body>
</html>`);
});

app.get('/pay/:transactionId', (req, res) => {
  const tx = findTransaction(req.params.transactionId);
  if (tx && tx.cashInId) return res.redirect(`/api/cash_in/${tx.cashInId}`);
  res.status(404).send('Transaction not found');
});

// ============================================================================
// SANDBOX MANAGEMENT ENDPOINTS
// ============================================================================

app.post('/sandbox/credentials/generate', (req, res) => {
  const id = uuidv4();
  const username = `test_${generateRandomString(8).toLowerCase()}`;
  const password = generateRandomString(16);
  const merchantId = `TEST${generateRandomString(12).toUpperCase()}`;
  const merchantKey = `KEY${generateRandomString(13).toUpperCase()}`;
  
  db.credentials.push({ id, username, password, merchantId, merchantKey, walletBalance: 10000.00, createdAt: new Date().toISOString(), lastLogin: null });
  saveDB(db);
  
  res.json({
    success: true,
    message: 'Sandbox credentials generated',
    credentials: { base_url: 'https://sandbox.directpayph.com/api', username, password, merchant_id: merchantId, merchant_key: merchantKey }
  });
});

app.get('/sandbox/credentials', (req, res) => {
  res.json({ success: true, credentials: db.credentials.map(c => ({ id: c.id, username: c.username, walletBalance: c.walletBalance })) });
});

app.get('/sandbox/transactions', (req, res) => {
  res.json({ success: true, transactions: db.transactions.slice(-100).reverse() });
});

app.post('/sandbox/simulate/complete/:transactionId', async (req, res) => {
  const txIndex = db.transactions.findIndex(t => t.transactionId === req.params.transactionId);
  if (txIndex === -1) return res.status(404).json({ error: 'Transaction not found' });
  
  const tx = db.transactions[txIndex];
  if (tx.status !== 'PENDING') return res.status(400).json({ error: `Already ${tx.status}` });
  
  db.transactions[txIndex].status = 'SUCCESS';
  db.transactions[txIndex].completedAt = new Date().toISOString();
  
  if (tx.type === 'cashin') {
    const credIndex = db.credentials.findIndex(c => c.id === tx.credentialId);
    if (credIndex !== -1) db.credentials[credIndex].walletBalance += tx.amount;
  }
  saveDB(db);
  
  if (tx.webhookUrl) {
    const payload = { transactionId: tx.transactionId, transaction_id: tx.transactionId, status: 'success', transaction_status: 'SUCCESS', amount: tx.amount.toString(), total_amount: tx.amount, reference: tx.transactionId, reference_number: tx.transactionId, merchantpaymentreferences: tx.merchantReference };
    const result = await sendWebhook(tx.webhookUrl, payload);
    db.webhookLogs.push({ id: uuidv4(), transactionId: tx.id, webhookUrl: tx.webhookUrl, payload: JSON.stringify(payload), responseStatus: result.status, responseBody: result.body, sentAt: new Date().toISOString() });
    saveDB(db);
  }
  
  res.json({ success: true, transaction_status: 'SUCCESS' });
});

app.post('/sandbox/simulate/fail/:transactionId', async (req, res) => {
  const txIndex = db.transactions.findIndex(t => t.transactionId === req.params.transactionId);
  if (txIndex === -1) return res.status(404).json({ error: 'Transaction not found' });
  
  db.transactions[txIndex].status = 'FAILED';
  db.transactions[txIndex].completedAt = new Date().toISOString();
  saveDB(db);
  
  const tx = db.transactions[txIndex];
  if (tx.webhookUrl) {
    await sendWebhook(tx.webhookUrl, { transactionId: tx.transactionId, transaction_status: 'FAILED', total_amount: tx.amount, error: 'Payment declined' });
  }
  
  res.json({ success: true });
});

app.post('/sandbox/webhook/trigger', async (req, res) => {
  const { webhook_url, payload } = req.body;
  if (!webhook_url) return res.status(400).json({ error: 'webhook_url required' });
  
  const result = await sendWebhook(webhook_url, payload || { transactionId: 'TEST-' + generateRandomString(10), transaction_status: 'SUCCESS', total_amount: 100, test: true });
  res.json({ success: result.status >= 200 && result.status < 300, response_status: result.status });
});

app.get('/sandbox/webhooks', (req, res) => {
  res.json({ success: true, logs: db.webhookLogs.slice(-50).reverse() });
});

// ============================================================================
// PRODUCTION-MIRROR API ENDPOINTS
// ============================================================================

app.get('/api/csrf_token', (req, res) => {
  const csrfToken = generateRandomString(64, 'hex');
  res.setHeader('Set-Cookie', `PHPSESSID=${generateRandomString(26).toLowerCase()}; path=/; HttpOnly; SameSite=None`);
  res.json({ message: 'Done', csrf_token: csrfToken });
});

app.post('/api/create/login', (req, res) => {
  const { username, password } = req.body;
  const csrfToken = req.headers['x-csrf-token'];
  if (!csrfToken) return res.status(400).json({ status: 'error', message: 'CSRF token required' });
  
  const credential = findCredential(username, password);
  if (!credential) return res.json({ status: 'error', message: 'Incorrect login information.' });
  
  const token = generateRandomString(96, 'hex');
  db.sessions.push({ id: uuidv4(), credentialId: credential.id, token, csrfToken, expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString() });
  
  const credIndex = db.credentials.findIndex(c => c.id === credential.id);
  if (credIndex !== -1) db.credentials[credIndex].lastLogin = new Date().toISOString();
  saveDB(db);
  
  res.setHeader('Set-Cookie', `api_key=${token}; path=/; HttpOnly`);
  res.json({ status: 'success', message: 'Logged in successfully.', data: { username: credential.username, token } });
});

app.post('/api/pay_cashin', (req, res) => {
  const session = validateToken(req);
  if (!session) return res.status(401).json({ error: '401 Unauthorized - Invalid or Expired Token' });
  
  const { amount, webhook, redirectUrl, merchantpaymentreferences } = req.body;
  if (!amount || parseFloat(amount) < 100) return res.json({ status: 'error', message: 'Invalid response from API.' });
  if (!webhook || !redirectUrl) return res.json({ error: 'Required fields are missing.' });
  
  const transactionId = generateTransactionId('AQ');
  const cashInId = generateCashInId();
  const parsedAmount = parseFloat(amount);
  
  db.transactions.push({ id: uuidv4(), credentialId: session.credentialId, type: 'cashin', transactionId, cashInId, amount: parsedAmount, status: 'PENDING', webhookUrl: webhook, redirectUrl, merchantReference: merchantpaymentreferences || '', qrphRaw: generateQRPHRaw(parsedAmount, transactionId), createdAt: new Date().toISOString() });
  saveDB(db);
  
  res.json({ status: 'success', link: `https://sandbox.directpayph.com/api/cash_in/${cashInId}`, transactionId, qrphraw: generateQRPHRaw(parsedAmount, transactionId), redirectionurl: redirectUrl });
});

app.get('/api/cashin_transactions_status/:transactionId', (req, res) => {
  const session = validateToken(req);
  if (!session) return res.status(401).json({ error: '401 Unauthorized - Invalid or Expired Token' });
  
  const tx = findTransaction(req.params.transactionId);
  if (!tx) return res.json({ status: false, message: 'Validation errors occurred.', errors: { field: 'referenceNumber', message: 'Transaction not found.' } });
  
  res.json({ success: true, reference_number: tx.transactionId, total_amount: tx.amount, transaction_status: tx.status });
});

app.post('/api/create_pay_out', (req, res) => {
  const session = validateToken(req);
  if (!session) return res.status(401).json({ error: '401 Unauthorized - Invalid or Expired Token' });
  
  const xData = req.headers['x-data'], xCode = req.headers['x-code'];
  const merchantTxId = req.headers['merchant_payment_transaction_id'];
  if (!xData || !xCode) return res.json({ error: 'Missing API key' });
  
  let payload;
  try {
    const key = Buffer.from(session.merchantKey, 'utf8');
    const iv = Buffer.from(session.merchantId, 'utf8');
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    payload = JSON.parse(decipher.update(xData, 'base64', 'utf8') + decipher.final('utf8'));
  } catch { return res.json({ error: 'JSON decode error: Syntax error' }); }
  
  const amount = parseFloat(payload.amount);
  const credential = findCredentialById(session.credentialId);
  if (!credential || credential.walletBalance < amount) return res.json({ status: 'error', message: 'Insufficient balance.', data: [] });
  
  const transactionId = generateTransactionId('AI');
  const payoutHash = generateRandomString(32, 'hex');
  
  db.transactions.push({ id: uuidv4(), credentialId: session.credentialId, type: 'payout', transactionId, amount, status: 'PENDING', bankCode: xCode, accountNumber: payload.account_number, accountName: payload.name, merchantReference: merchantTxId || '', payoutHash, createdAt: new Date().toISOString() });
  
  const credIndex = db.credentials.findIndex(c => c.id === session.credentialId);
  if (credIndex !== -1) db.credentials[credIndex].walletBalance -= amount;
  saveDB(db);
  
  res.json({ status: 'successful', payoutlink: `https://sandbox.directpayph.com/api/payout/${payoutHash}` });
});

app.get('/api/payout/:hash', (req, res) => {
  const session = validateToken(req);
  if (!session) return res.status(401).json({ error: '401 Unauthorized - Invalid or Expired Token' });
  
  const tx = findTransactionByHash(req.params.hash);
  if (!tx) return res.json({ status: 'error', message: 'Please Contact Your IT Support', data: { transaction_id: null, payout_gateway: null } });
  
  const gateways = { '0093': 'G-Xchange / GCash', '0483': 'Maya Philippines, Inc.', '7031': 'Maya Bank, Inc.', '7003': 'GrabPay', '0010': 'BPI', '0053': 'BDO Unibank, Inc.' };
  
  const txIndex = db.transactions.findIndex(t => t.payoutHash === req.params.hash);
  if (txIndex !== -1) { db.transactions[txIndex].status = 'SUCCESS'; db.transactions[txIndex].completedAt = new Date().toISOString(); saveDB(db); }
  
  res.json({ status: 'success', message: 'Successfully Processed', data: { transaction_id: tx.transactionId, merchant_payment_transaction_id: tx.merchantReference, payout_gateway: gateways[tx.bankCode] || 'Unknown' } });
});

app.get('/api/payoutstatus/:hash', (req, res) => {
  const tx = findTransactionByHash(req.params.hash);
  if (!tx) return res.json({ status: 'error', message: 'Transaction not found' });
  res.json({ status: tx.status === 'SUCCESS' ? 'success' : 'pending', message: tx.status === 'SUCCESS' ? 'Successfully Processed' : 'Processing', data: { transaction_id: tx.transactionId } });
});

app.get('/api/user/info', (req, res) => {
  const session = validateToken(req);
  if (!session) return res.status(401).json({ error: '401 Unauthorized - Invalid or Expired Token' });
  
  const credential = findCredentialById(session.credentialId);
  const userTxs = db.transactions.filter(t => t.credentialId === session.credentialId);
  
  res.json({
    status: 'success', message: 'Data loaded successfully.',
    data: { username: credential.username, email: Buffer.from(`${credential.username}@sandbox.directpayph.com`).toString('base64'), fname: null, lname: null, address: null, contact_number: '000000', wallet_funds: credential.walletBalance.toFixed(2), total_amount_failed: userTxs.filter(t => t.status === 'FAILED').reduce((sum, t) => sum + t.amount, 0).toFixed(2), total_amount: userTxs.filter(t => t.status === 'SUCCESS').reduce((sum, t) => sum + t.amount, 0).toFixed(2) }
  });
});

app.get('/api/user/balance', (req, res) => {
  const session = validateToken(req);
  if (!session) return res.status(401).json({ error: '401 Unauthorized - Invalid or Expired Token' });
  res.json({ status: 'success', balance: findCredentialById(session.credentialId).walletBalance.toFixed(2) });
});

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'directpay-sandbox', version: '1.0.0' }));

app.listen(PORT, () => console.log(`🧪 DirectPay Sandbox running at http://localhost:${PORT}`));

export default app;
