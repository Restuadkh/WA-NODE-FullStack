module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'ui-sans-serif', 'system-ui', 'sans-serif']
      },
      colors: {
        brand: {
          50: '#FFF7F1',
          100: '#FFEBDD',
          200: '#FFD4B8',
          300: '#FFB985',
          400: '#FF9A52',
          500: '#F97316',
          600: '#EA6A0A',
          700: '#C25107',
          800: '#9A4010',
          900: '#7C3610'
        },
        ink: '#2B2B2B',
        muted: '#7A7A7A',
        surface: '#FFFDFC'
      },
      boxShadow: {
        soft: '0 8px 24px rgba(255,140,50,0.08)',
        card: '0 2px 10px rgba(43,43,43,0.04)'
      }
    }
  },
  plugins: []
};
