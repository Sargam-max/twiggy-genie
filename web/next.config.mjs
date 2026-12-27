const dev = process.env.NODE_ENV === 'development';

/** Production is a static export served by the API server; in dev, /api is proxied to it. */
export default dev
  ? { rewrites: async () => [{ source: '/api/:path*', destination: 'http://127.0.0.1:4000/api/:path*' }] }
  : { output: 'export' };
