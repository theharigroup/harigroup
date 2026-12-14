// Build-time Tailwind config (same theme the site used with the Tailwind CDN script).
// Rebuild after you add or change Tailwind classes in any page or script: see README.md in this folder.
module.exports = {
            content: ['../../*.html', '../../js/**/*.js', '../../pwa/*.html'],
  theme: {
                extend: {
                    colors: {
                        navy: {
                            50: '#f0f4f9',
                            100: '#dbe4f0',
                            600: '#1d4ed8',
                            800: '#0f3763',
                            900: '#0a2342',
                            950: '#06152a',
                        },
                        amber: {
                            300: '#fcd34d',
                            400: '#fbbf24',
                            500: '#f59e0b',
                        },
                        cyan: {
                            500: '#06b6d4',
                            600: '#0891b2',
                        }
                    },
                    fontFamily: {
                        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
                        mono: ['JetBrains Mono', 'monospace'],
                    }
                }
            }
        };
