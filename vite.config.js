import { defineConfig } from 'vite';
import { protocolLibrary } from './tools/protocol-library.mjs';

export default defineConfig({
  plugins: [protocolLibrary()],
});
