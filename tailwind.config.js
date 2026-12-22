/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: 'var(--bg-canvas)',
        surface: 'var(--bg-surface)',
        'surface-soft': 'var(--bg-surface-soft)',
        ink: 'var(--ink-primary)',
        muted: 'var(--ink-muted)',
        accent: 'var(--accent)',
        'accent-soft': 'var(--accent-soft)',
        'accent-ink': 'var(--accent-ink)',
        ok: 'var(--ok)',
        'ok-soft': 'var(--ok-soft)',
        danger: 'var(--danger)',
        'danger-soft': 'var(--danger-soft)',
        clay: {
          50: '#FAF6F0',
          100: '#F2E9DC',
          200: '#E5D5BE',
          300: '#D4BC9A',
          400: '#BFA077',
        },
      },
      fontFamily: {
        display: ['Fraunces', 'Georgia', 'serif'],
        sans: [
          'Karla',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'system-ui',
          'sans-serif',
        ],
      },
      boxShadow: {
        clay: 'var(--shadow-clay)',
        'clay-sm': 'var(--shadow-clay-sm)',
        card: 'var(--shadow-clay)',
        dock: 'var(--shadow-clay)',
        soft: 'var(--shadow-clay-sm)',
      },
    },
  },
  plugins: [],
};
