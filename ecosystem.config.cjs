module.exports = {
  apps: [
    {
      name: 'directpay-sandbox',
      cwd: '/srv/apps/directpay-sandbox',
      script: 'server.js',
      watch: false,
      instances: 1,
      autorestart: true,
      max_memory_restart: '256M',
      env: {
        NODE_ENV: 'production',
        PORT: 3050
      }
    }
  ]
};
