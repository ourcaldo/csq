import { z } from "zod";

export type FbLoginResponse = {
  authResponse?: { code?: string } | null;
  status?: string;
};

type FbSdk = {
  init: (options: {
    appId: string;
    autoLogAppEvents: boolean;
    xfbml: boolean;
    version: string;
  }) => void;
  login: (
    callback: (response: FbLoginResponse) => void,
    options: {
      config_id: string;
      response_type: "code";
      override_default_response_type: boolean;
      extras: { setup: Record<string, unknown> };
    }
  ) => void;
};

declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

const GRAPH_VERSION = "v25.0";
let loadPromise: Promise<FbSdk> | null = null;

// Load and initialize the Facebook JavaScript SDK on demand. The SDK calls
// window.fbAsyncInit after loading; resolve once FB.init has run.
export function loadFacebookSdk(appId: string): Promise<FbSdk> {
  if (window.FB) return Promise.resolve(window.FB);
  if (loadPromise) return loadPromise;
  loadPromise = new Promise<FbSdk>((resolve, reject) => {
    const scriptId = "facebook-jssdk";
    const existing = document.getElementById(scriptId);
    window.fbAsyncInit = () => {
      const fb = window.FB;
      if (!fb) {
        reject(new Error("Facebook SDK tidak tersedia."));
        return;
      }
      fb.init({ appId, autoLogAppEvents: true, xfbml: true, version: GRAPH_VERSION });
      resolve(fb);
    };
    if (existing) {
      if (window.FB) window.fbAsyncInit();
      return;
    }
    const script = document.createElement("script");
    script.id = scriptId;
    script.async = true;
    script.defer = true;
    script.crossOrigin = "anonymous";
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.onerror = () => {
      loadPromise = null;
      reject(new Error("Gagal memuat Facebook SDK."));
    };
    document.body.appendChild(script);
  });
  return loadPromise;
}

// Session logging event emitted by Embedded Signup in a postMessage. The
// payload is untrusted browser input, so validate it with Zod.
export const embeddedSignupEventSchema = z.object({
  type: z.literal("WA_EMBEDDED_SIGNUP"),
  event: z.string().optional(),
  data: z
    .object({
      waba_id: z.string().optional(),
      waba_ids: z.array(z.string()).optional(),
      phone_number_id: z.string().optional(),
      current_step: z.string().optional(),
      error_message: z.string().optional(),
      error_code: z.union([z.number(), z.string()]).optional(),
    })
    .optional(),
});
export type EmbeddedSignupEvent = z.infer<typeof embeddedSignupEventSchema>;

export function isFacebookMessageOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      url.protocol === "https:" &&
      (url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com"))
    );
  } catch {
    return false;
  }
}

// Meta posts the session info as a JSON string in event.data. Accept an
// already-parsed object too, but always validate the shape with Zod.
export function parseEmbeddedSignupMessage(data: unknown): EmbeddedSignupEvent | null {
  let raw: unknown = data;
  if (typeof data === "string") {
    try {
      raw = JSON.parse(data);
    } catch {
      return null;
    }
  }
  const parsed = embeddedSignupEventSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
