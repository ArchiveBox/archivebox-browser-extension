import { defaultExclusions, defaultInclusions, urlPresets } from './urlPresets';
import { t, uiLanguages } from './i18n';
import { supportsMhtmlCapture } from './browserCapabilities';
import { appConnection } from './appConnection';
import { activeServer, validateRegistry, defaultServerPolicy } from './server_registry';
import type { ConfigPatch, ConfigState, Persona, ServerConfiguration, ServerRegistry, ServerPolicy } from './types';
import { retentionDurations } from './types';
import { capturePlugins } from './captureStatus';
import { uuidv7 } from './uuid';
import { migratePublishedStorage } from './storage_migration';

const defaultConfig: ConfigState = {
  schema_version: 1, servers: [], active_server_id: null, default_server_ids: [], server_policies: {},
  ui_language: 'auto',
  match_urls: '',
  exclude_urls: '',
  match_url_presets: [],
  exclude_url_presets: defaultExclusions,
  local_retention_ms: 2592000000,
  capture_retention_ms: {},
  enable_auto_archive: false,
  save_snapshots_locally: true,
  save_screenshots_locally: false,
  save_viewport_screenshots_locally: true,
  save_mhtml_locally: supportsMhtmlCapture,
  save_singlefile_locally: false,
  singlefile_extension_id: '',
  tab_manager_plus_extension_id: '',
};

// Every storage key getConfig() reads, so UIs can tell which changes affect it.
export const configStorageKeys: ReadonlySet<string> = new Set([...Object.keys(defaultConfig), 'server_registry', 'server_policies']);

const localOutputSettings = ['save_viewport_screenshots_locally', 'save_screenshots_locally', 'save_mhtml_locally', 'save_singlefile_locally'] as const;

async function getServerRegistry(): Promise<ServerRegistry> {
  await migratePublishedStorage();
  const { server_registry } = await browser.storage.local.get('server_registry');
  if (server_registry) {
    validateRegistry(server_registry as ServerRegistry);
    return server_registry as ServerRegistry;
  }
  const registry: ServerRegistry = await appConnection() ?? {
    schema_version: 1,
    servers: [],
    active_server_id: null,
    default_server_ids: [],
  };
  validateRegistry(registry);
  return registry;
}

export async function getConfig(): Promise<ConfigState> {
  const registry = await getServerRegistry();
  const local = await browser.storage.local.get(Object.keys(defaultConfig));
  const config: ConfigState = {
    ...defaultConfig,
    // Never broaden an existing allowlist, including an explicitly cleared
    // one. New installs can preview the four sites before opting in.
    match_url_presets: 'match_urls' in local || local.enable_auto_archive ? [] : defaultInclusions,
    ...Object.fromEntries(Object.keys(defaultConfig).filter((key) => key in local).map((key) => [key, local[key]])),
    ...registry,
  };
  if ((config.ui_language !== 'auto' && !Object.hasOwn(uiLanguages, config.ui_language))
    || !retentionDurations.includes(config.local_retention_ms)
    || !config.capture_retention_ms || typeof config.capture_retention_ms !== 'object' || Array.isArray(config.capture_retention_ms)
    || Object.entries(config.capture_retention_ms).some(([kind, value]) => !(kind in capturePlugins) || !retentionDurations.includes(value))
    || [config.match_url_presets, config.exclude_url_presets].some(list => !Array.isArray(list) || list.some(key => typeof key !== 'string' || !Object.hasOwn(urlPresets, key)))
    || [config.match_urls, config.exclude_urls, config.singlefile_extension_id, config.tab_manager_plus_extension_id].some((value) => typeof value !== 'string')
    || [config.enable_auto_archive, config.save_snapshots_locally, ...localOutputSettings.map(key => config[key])].some((value) => typeof value !== 'boolean')) {
    throw new Error(t('Saved extension settings are invalid.'));
  }
  if (localOutputSettings.some(key => config[key])) config.save_snapshots_locally = true;
  return config;
}

export async function setConfig(config: ConfigPatch): Promise<void> {
  // Global capture/UI settings are independent of server registry edits.
  const { schema_version, servers, active_server_id, default_server_ids, server_policies, ...preferences } = config;
  if (server_policies !== undefined || servers !== undefined || active_server_id !== undefined || default_server_ids !== undefined || schema_version !== undefined) {
    throw new Error('Use server registry operations to change destinations.');
  }
  // The background owns this transaction so closing/reloading options cannot
  // cancel a read-modify-write, and concurrent tabs cannot lose other types.
  await navigator.locks.request('archivebox-config', async () => {
    // Pin the starting selection on the first edit so adding a custom
    // rule or enabling archiving doesn't make the initial sites disappear.
    if (preferences.match_url_presets === undefined && (preferences.match_urls !== undefined || preferences.enable_auto_archive !== undefined)) {
      const stored = await browser.storage.local.get(['match_url_presets', 'match_urls', 'enable_auto_archive']);
      if (!('match_url_presets' in stored)) {
        preferences.match_url_presets = 'match_urls' in stored || stored.enable_auto_archive ? [] : defaultInclusions;
      }
    }
    if (preferences.save_snapshots_locally === false) {
      for (const key of localOutputSettings) preferences[key] = false;
    } else if (localOutputSettings.some(key => preferences[key] === true)) {
      preferences.save_snapshots_locally = true;
    }
    if (preferences.local_retention_ms !== undefined || preferences.capture_retention_ms !== undefined) {
      const current = await getConfig();
      const limit = preferences.local_retention_ms ?? current.local_retention_ms;
      const captures = { ...current.capture_retention_ms, ...preferences.capture_retention_ms };
      preferences.capture_retention_ms = Object.fromEntries(Object.entries(captures)
        .filter(([, value]) => value !== null).map(([kind, value]) => [kind,
          limit !== 'never' && (value === 'never' || (value !== null && value > limit)) ? limit : value,
        ]));
    }
    await browser.storage.local.set(preferences);
  });
}

export async function updateServer(id: string | null, patch: Partial<Omit<ServerConfiguration, 'id'>> & { policy?: Partial<ServerPolicy> }): Promise<ServerConfiguration> {
  const current = await getServerRegistry();
  return navigator.locks.request('archivebox-server-registry', async () => {
    const { server_registry, server_policies = {} } = await browser.storage.local.get(['server_registry', 'server_policies']);
    const policies = server_policies as Record<string, ServerPolicy>;
    const registry = structuredClone((server_registry || current) as ServerRegistry);
    const original = registry.servers.find((item) => item.id === id);
    if (id && !original) throw new Error(t('This server profile was removed. Reload settings before editing it.'));
    const normalizedAddress = patch.server === undefined ? undefined : new URL(patch.server.trim()).origin;
    const addressChanged = normalizedAddress !== undefined && normalizedAddress !== original?.server;
    const previous = addressChanged ? registry.servers.find((item) => item.server === normalizedAddress) : original;
    const { policy, ...fields } = patch;
    if (previous && Object.keys(fields).length === 0) {
      await browser.storage.local.set({ server_policies: {
        ...policies, [previous.id]: { ...defaultServerPolicy, ...policies[previous.id], ...policy },
      } });
      return previous;
    }
    const server: ServerConfiguration = {
      id: previous?.id || crypto.randomUUID(), name: '', server: '', token: '', persona: null,
      ...previous, ...fields,
    };
    server.server = normalizedAddress ?? server.server;
    server.name = patch.name ?? previous?.name ?? new URL(server.server).hostname;
    const index = registry.servers.findIndex((item) => item.id === server.id);
    if (index < 0) registry.servers.push(server); else registry.servers[index] = server;
    // Current single-destination configuration screen explicitly edits its submission destination.
    if (!previous || addressChanged) {
      registry.active_server_id = server.id;
      registry.default_server_ids = [server.id];
    }
    validateRegistry(registry);
    const nextPolicy = { ...defaultServerPolicy, ...policies[server.id], ...policy };
    await browser.storage.local.set({ server_registry: registry, server_policies: { ...policies, [server.id]: nextPolicy } });
    return server;
  });
}

export async function removeServer(id: string): Promise<void> {
  const current = await getServerRegistry();
  await navigator.locks.request('archivebox-server-registry', async () => {
    const stored = await browser.storage.local.get(['server_registry', 'server_policies']);
    const registry = structuredClone((stored.server_registry ?? current) as ServerRegistry);
    registry.servers = registry.servers.filter((server) => server.id !== id);
    registry.default_server_ids = registry.default_server_ids.filter((value) => value !== id);
    if (registry.active_server_id === id) registry.active_server_id = registry.servers[0]?.id ?? null;
    const server_policies = { ...stored.server_policies as Record<string, ServerPolicy> };
    delete server_policies[id];
    validateRegistry(registry);
    await browser.storage.local.set({ server_registry: registry, server_policies });
  });
}

export async function getArchiveBoxServerUrl(): Promise<string> {
  return activeServer(await getConfig())?.server || '';
}

export async function getPersonas(): Promise<{
  personas: Persona[];
  active_persona: string;
  anonymous_persona?: string;
}> {
  await migratePublishedStorage();
  const { personas = [], active_persona = '', anonymous_persona } = await browser.storage.local.get([
    'personas',
    'active_persona',
    'anonymous_persona',
  ]);
  return {
    personas: Array.isArray(personas) ? (personas as Persona[]) : [],
    active_persona: String(active_persona || ''),
    anonymous_persona: anonymous_persona as string | undefined,
  };
}

export async function setPersonas(personas: Persona[]): Promise<void> {
  await browser.storage.local.set({ personas });
}

export async function mutatePersonas(update: (personas: Persona[]) => Persona[]): Promise<Persona[]> {
  return navigator.locks.request('archivebox-personas', async () => {
    const current = (await getPersonas()).personas;
    const next = update(current);
    if (JSON.stringify(next) !== JSON.stringify(current)) await setPersonas(next);
    return next;
  });
}

export async function updatePersona(id: string, update: (persona: Persona) => Persona): Promise<Persona | undefined> {
  const personas = await mutatePersonas((items) => items.map((item) => item.id === id ? update(item) : item));
  return personas.find((item) => item.id === id);
}

export async function setActivePersona(active_persona: string): Promise<void> {
  await browser.storage.local.set({ active_persona });
}

export function defaultPersona(name: string): Persona {
  return {
    id: uuidv7(),
    name,
    created: new Date().toISOString(),
    last_used: null,
    cookies: {},
    settings: {},
  };
}

export async function ensurePersonas() {
  return navigator.locks.request('archivebox-personas', async () => {
    let { personas, active_persona, anonymous_persona } = await getPersonas();
    if (personas.length === 0) {
      personas = ['Private', 'Work'].map(defaultPersona);
      await setPersonas(personas);
    }
    if (anonymous_persona === undefined) {
      // ArchiveBox matches the first sync by name. Keep existing profile IDs
      // and per-server choices when upgrading from browser-specific defaults.
      const name = 'Anonymous';
      const persona = personas.find(item => item.name === name) || defaultPersona(name);
      if (!personas.includes(persona)) { personas.push(persona); await setPersonas(personas); }
      anonymous_persona = persona.id;
      await browser.storage.local.set({ anonymous_persona });
    }
    if (!active_persona && personas[0]) {
      active_persona = personas[0].id;
      await setActivePersona(active_persona);
    }
    return { personas, active_persona, anonymous_persona };
  });
}

export { defaultConfig };
