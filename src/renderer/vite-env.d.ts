/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_BRIDGE_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
