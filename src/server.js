require('dotenv').config();
const express     = require('express');
const helmet      = require('helmet');
const cors        = require('cors');
const morgan      = require('morgan');
const rateLimit   = require('express-rate-limit');

const authRouter          = require('./routes/auth');
const societesRouter      = require('./routes/societes');
const domiciliatairesRouter = require('./routes/domiciliataires');
const { contratsRouter, courriersRouter, facturesRouter, alertesRouter, dashboardRouter }
  = require('./routes/operations');

const app = express();
const API = process.env.API_PREFIX || '/api/v1';

// ─── SÉCURITÉ ─────────────────────────────────────────────────
app.use(helmet());
app.use(cors({
origin: '*', 
credentials: true,
}));

// ─── RATE LIMITING ────────────────────────────────────────────
const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000'),
  max:      parseInt(process.env.RATE_LIMIT_MAX || '100'),
  message: { error: 'Trop de requêtes, réessayez dans quelques minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

// ─── PARSING & LOGGING ────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

// ─── ROUTES ───────────────────────────────────────────────────
app.use(`${API}/auth`,              authRouter);
app.use(`${API}/dashboard`,         dashboardRouter);
app.use(`${API}/domiciliataires`,   domiciliatairesRouter);
app.use(`${API}/societes`,          societesRouter);
app.use(`${API}/contrats`,          contratsRouter);
app.use(`${API}/courriers`,         courriersRouter);
app.use(`${API}/factures`,          facturesRouter);
app.use(`${API}/alertes`,           alertesRouter);

// ─── HEALTH CHECK ─────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    version: '1.0.0',
    env: process.env.NODE_ENV,
    timestamp: new Date().toISOString()
  });
});

// ─── 404 ──────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} introuvable` });
});

// ─── ERREUR GLOBALE ───────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[ERROR]', err);
  const status = err.status || 500;
  res.status(status).json({
    error: process.env.NODE_ENV === 'production'
      ? 'Erreur interne du serveur'
      : err.message,
    ...(process.env.NODE_ENV !== 'production' && { stack: err.stack }),
  });
});

// ─── DÉMARRAGE ────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '4000');
app.listen(PORT, () => {
  console.log(`\n🚀 DomiMaroc API démarrée`);
  console.log(`   Environnement : ${process.env.NODE_ENV || 'development'}`);
  console.log(`   Port          : ${PORT}`);
  console.log(`   API prefix    : ${API}`);
  console.log(`   Health check  : http://localhost:${PORT}/health\n`);
});

module.exports = app;
