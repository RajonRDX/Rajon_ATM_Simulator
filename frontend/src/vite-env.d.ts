/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_BACKEND_URL?: string;
  readonly VITE_HOST_URL?: string;
  readonly VITE_HOST_MODE?: string;
  readonly VITE_KEEPALIVE_INTERVAL_SEC?: string;
  readonly VITE_ATM_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
