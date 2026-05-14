/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        mm: {
          bg: '#071a14',
          surface: 'rgba(5, 22, 17, 0.72)',
          'surface-strong': 'rgba(8, 30, 23, 0.92)',
          border: 'rgba(148, 255, 194, 0.22)',
          'border-strong': 'rgba(148, 255, 194, 0.45)',
          accent: '#34d399',
          'accent-soft': '#6ee7b7',
          text: '#e6fff4',
          'text-muted': '#b7f7d6',
          'text-dim': 'rgba(183, 247, 214, 0.6)',
        },
      },
    },
  },
  plugins: [],
};
