/** Second Tailwind build: the check-in admin + gate UIs mounted inside the portal (public/checkin/portal-ck.css).
 *  No preflight (it would restyle the portal) and every utility is scoped under `.ck`. */
module.exports = {
  corePlugins: { preflight: false },
  important: '.ck',
  content: ['./public/checkin/admin.js', './public/checkin/gate.js', './public/app.js'],
  theme: { extend: {} },
  plugins: [],
};
