/** Tailwind build for the event check-in pages (compiled to public/checkin/checkin.css, no CDN). */
module.exports = {
  darkMode: ['selector', '[data-theme="dark"]'],
  content: ['./public/checkin/form.html', './public/checkin/form.js', './public/checkin/expired.html'],
  theme: { extend: {} },
  plugins: [],
};
