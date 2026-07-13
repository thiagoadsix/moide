/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Instance tag shown as a title-bar pill — set by scripts/dev-instance.sh. */
  readonly VITE_MOIDE_INSTANCE_TAG?: string;
  /** Instance accent color tinting the logo — set by scripts/dev-instance.sh. */
  readonly VITE_MOIDE_INSTANCE_COLOR?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
