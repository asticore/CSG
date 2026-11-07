/** Tailwind build for the event check-in pages (compiled to public/checkin/checkin.css, no CDN). */
module.exports = {
  content: ['./public/checkin/**/*.{html,js}', '!./public/checkin/**/*.min.js'],
  theme: { extend: {} },
  plugins: [],
};
