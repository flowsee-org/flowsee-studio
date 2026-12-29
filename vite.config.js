import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  for (const [key, value] of Object.entries(env)) if (key.startsWith("STUDIO_") || key.startsWith("SMTP_")) process.env[key] ??= value;
  const { localBackendPlugin } = await import("./backend/local-backend.mjs");
  return {
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    plugins: [react(), localBackendPlugin()],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/node_modules/recharts/') || id.includes('/node_modules/d3-')) return 'charts-vendor';
            if (id.includes('/node_modules/@tiptap/') || id.includes('/node_modules/prosemirror')) return 'editor-vendor';
            if (id.includes('/node_modules/jspdf') || id.includes('/node_modules/html2canvas') || id.includes('/node_modules/xlsx')) return 'export-vendor';
            if (id.includes('/node_modules/chatcn-icons/')) return 'icons-vendor';
            if (id.includes('/node_modules/@radix-ui/')) return 'radix-vendor';
            if (
              id.includes('/node_modules/react/') ||
              id.includes('/node_modules/react-dom/') ||
              id.includes('/node_modules/scheduler/') ||
              id.includes('/node_modules/react-router/') ||
              id.includes('/node_modules/react-router-dom/')
            ) {
              return 'react-vendor';
            }
            return undefined;
          },
        },
      },
    },
  };
});
