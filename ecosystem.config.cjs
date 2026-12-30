// pm2 process for the r0 rooms engine. Listens on 127.0.0.1:8096 only; r0's gateway hands /api/rooms on to it.
module.exports = {
  apps: [{
    name: 'r0-rooms',
    script: 'dist/rooms.mjs',
    cwd: __dirname,
    node_args: '--disable-warning=ExperimentalWarning',
    env: { NODE_ENV: 'production', ROOMS_MINT: require('node:path').join(__dirname, 'local', 'mint.mjs'), ROOMS_CHAIN: 'base', ROOMS_CALLS_PER_DAY: '250000' },
    max_memory_restart: '900M',
    time: false,
    merge_logs: true,
  }],
};
