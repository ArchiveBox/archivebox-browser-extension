import { serverFetch } from './localServer';
import { formatCookiesAsNetscape } from './cookies';
import { t } from './i18n';
import { hasServerHostPermission } from './archivebox';
import { capturePersonaStorage } from './personaStorage';
import { currentBrowserIdentity } from './personaSettings';
import { updatePersona } from './storage';
import type { Persona, StoredCookie, ServerConfiguration } from './types';

type Serializable = string | number | boolean | null | Serializable[] | { [key: string]: Serializable };

type PersonaSyncResponse = {
  created?: boolean;
  persona?: {
    id?: string;
    name?: string;
  };
  success?: boolean;
};

function normalizeServerUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  if (!trimmed) return '';
  return new URL(trimmed).origin;
}

function apiHeaders(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(apiKey ? {
      Authorization: `Bearer ${apiKey}`,
    } : {}),
  };
}

function toViewportSize(viewport?: string): string {
  const match = (viewport || '').match(/(\d+)\s*x\s*(\d+)/i);
  if (!match) return '';
  return `${match[1]},${match[2]}`;
}

function cookieForAuthJson(cookie: StoredCookie): Record<string, Serializable> {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    sameSite: cookie.sameSite || '',
    expirationDate: cookie.expirationDate || null,
  };
}

const withoutVersions = (userAgent = '') => userAgent.replace(/(\/|rv:)[\d.]+/g, '$1');

// A profile recorded from this browser exports its live identity on every sync,
// so browser updates and client hints always reach ArchiveBox together with
// the UA. A profile given another UA keeps that identity as configured.
async function syncedIdentity(persona: Persona): Promise<Persona['settings']> {
  const live = await currentBrowserIdentity();
  const { userAgent } = persona.settings;
  if (!userAgent || withoutVersions(userAgent) !== withoutVersions(live.userAgent)) return persona.settings;
  await updatePersona(persona.id, item => ({ ...item, settings: { ...item.settings, ...live } }));
  return { ...persona.settings, ...live };
}

async function buildPersonaSyncPayload(persona: Persona, includeIndexedDB: boolean) {
  // Cookies are the profile's login; browser storage only supplements them.
  const storage = await capturePersonaStorage(persona, includeIndexedDB).catch((error: unknown) => {
    console.warn(`ArchiveBox: kept saved browser storage for profile ${persona.name}: ${error instanceof Error ? error.message : String(error)}`);
    return persona.storage;
  });
  if (storage) await updatePersona(persona.id, item => ({ ...item, storage }));
  persona = { ...persona, settings: await syncedIdentity(persona) };
  const cookies = Object.values(persona.cookies || {}).flat().map(cookieForAuthJson);
  const viewportScale = Number(persona.settings.viewportScale || 1);

  return {
    extension_persona_id: persona.id,
    name: persona.name,
    settings: {
      user_agent: persona.settings.userAgent || '',
      ...(persona.settings.userAgentMetadata !== undefined ? { user_agent_metadata: persona.settings.userAgentMetadata } : {}),
      platform: persona.settings.platform || '',
      viewport_size: toViewportSize(persona.settings.viewport),
      viewport_device_scale_factor: Number.isFinite(viewportScale) ? viewportScale : 1,
      language: persona.settings.language || '',
      timezone: persona.settings.timezone || '',
      geolocation: persona.settings.geolocation ?? null,
      color_scheme: persona.settings.colorScheme || '',
    },
    cookies_txt: formatCookiesAsNetscape(persona.cookies || {}),
    auth_json: {
      TYPE: 'auth',
      SOURCE: 'archivebox-browser-extension',
      extension_persona_id: persona.id,
      captured_at: new Date().toISOString(),
      user_agent: persona.settings.userAgent || '',
      cookies,
      ...(storage ? {
        origins: storage.origins.map(origin => includeIndexedDB ? origin : {
          origin: origin.origin, localStorage: origin.localStorage,
        }),
        tabs: storage.tabs,
      } : {}),
    },
  };
}

export async function syncPersonaToArchiveBox(server: ServerConfiguration, persona: Persona, expectedServerOrigin?: string, includeIndexedDB = false): Promise<PersonaSyncResponse> {
  const serverUrl = normalizeServerUrl(server.server);
  if (expectedServerOrigin && serverUrl !== expectedServerOrigin) {
    throw new Error(t("ArchiveBox server changed; sync this profile to the new server manually."));
  }
  if (!serverUrl) throw new Error(t("Server not configured"));
  if (!server.token) throw new Error(t("API key required"));

  if (!(await hasServerHostPermission(serverUrl))) {
    throw new Error(t("Allow access to your ArchiveBox server in extension settings before syncing."));
  }
  const payload = await buildPersonaSyncPayload(persona, includeIndexedDB);
  if (includeIndexedDB && !payload.auth_json.origins?.length) return { success: true };

  const response = await serverFetch(`${serverUrl}/api/v1/personas/sync`, {
    method: 'POST',
    headers: apiHeaders(server.token),
    credentials: 'include',
    mode: 'cors',
    body: JSON.stringify(payload),
  });

  if (response.status === 404) {
    throw new Error(t("ArchiveBox server does not expose the 0.9 persona sync API."));
  }
  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `${response.status} ${response.statusText}`);
  }

  return await response.json() as PersonaSyncResponse;
}
