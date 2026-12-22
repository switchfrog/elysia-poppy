import { isIPv4 } from "node:net";
import { domainToUnicode } from "node:url";

type Authority = string & { readonly __brand: "Authority" };
type HttpsUrl = string & { readonly __brand: "HttpsUrl" };

export const discoveryPath = "/.well-known/poppy.json";
export const metadataPath = "/.well-known/oauth-protected-resource";

/** A conversation endpoint. UCP uses the serving origin's well-known profile. */
export interface Protocol {
  type: string;
  endpoint: string;
  description: string;
  access?: "session" | "signed_in" | undefined;
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export interface Extension {
  /** Major version, e.g. "1". */
  version: string;
  endpoint?: string | undefined;
  [key: string]: Json | undefined;
}

export interface Api {
  /** The protocol the endpoint implements. */
  type: "openapi" | "mcp";
  /** Absolute HTTPS URL of the schema or MCP server. */
  url: string;
  /** What the Personal Agent can do here. */
  description: string;
}

export interface ScopeHint {
  /** Most consequential action allowed by this scope. */
  changes: "none" | "reversible" | "irreversible";
  /** Whether any action shows or changes personal data. */
  personal_data: boolean;
}

export interface OAuth {
  /** Exact HTTPS issuer identifier, without query or fragment. */
  issuer: string;
  /** Keep issuer identity but offer no agent sign-in. */
  disabled?: boolean | undefined;
  /** Scope tokens in managed RFC 9728 metadata. */
  scopes_supported?: readonly string[] | undefined;
  /** Descriptions for scopes not already described by OpenAPI. */
  scopes?: Record<string, string> | undefined;
  /** Optional consequences for each scope, published alongside descriptions. */
  scope_hints?: Record<string, ScopeHint> | undefined;
}

/** Public Poppy 1.0 declarations. Never put credentials in these options. */
export interface PoppyOptions {
  protocol_version?: "1.0" | undefined;
  /** Other discovery documents on the same host. */
  supported_versions?: Record<string, string> | undefined;
  /** Existing conversation protocols offered by the Company Agent. */
  agent?: { protocols: readonly Protocol[] } | undefined;
  /** HTTPS service for tasks, skills and feedback. */
  tasks?: { endpoint: string } | undefined;
  /** Use a standard name or a domain/name, with one entry per major version. */
  extensions?: Record<string, readonly Extension[]> | undefined;
  /** Company identity. */
  organization: {
    /** Public display name. */
    name: string;
    /** Exact host without scheme, path or :443. */
    domain: string;
    /** Absolute HTTPS logo URL. */
    logo_uri?: string | undefined;
  };
  /** Serve discovery. Defaults to true. */
  enabled?: boolean | undefined;
  /** Exact hosts, replacing the organization domain. */
  hosts?: readonly string[] | undefined;
  /** False delegates to the app. True reserves the path; don't add overlapping routes afterwards. */
  manageOAuthRoute?: boolean | undefined;
  /** Defaults to signed-out browsing. */
  web?:
    | {
        /** Requires an API or Company Agent and no browser join. */
        disabled?: boolean | undefined;
        /** Browser sign-in grants full account access. Requires browser join. */
        unscoped?: boolean | undefined;
        /** HTTPS base URL of your existing browser join flow. */
        browser_session_endpoint?: string | undefined;
      }
    | undefined;
  /** Existing Session-aware APIs, each with an HTTPS URL and short description. */
  apis?: readonly Api[] | undefined;
  /** Existing issuer. Without one the managed RFC 9728 route returns 404. */
  oauth?: OAuth | undefined;
}

function invalid(field: string, message: string): never {
  throw new TypeError(`[elysia-poppy] ${field}: ${message}`);
}

// Getters and hidden properties can serialize differently from the values we check.
function dataProperties(value: object, path: string) {
  for (const key of Reflect.ownKeys(value)) {
    if (key === "length" && Array.isArray(value)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (typeof key !== "string" || !descriptor.enumerable || !("value" in descriptor))
      invalid(path, "expected plain enumerable data");
  }
}

function fields(
  value: unknown,
  path: string,
  keys?: string[],
): asserts value is Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(value))
  )
    invalid(path, "expected an object");
  dataProperties(value, path);
  if (keys)
    for (const key of Object.keys(value)) {
      if (!keys.includes(key)) invalid(`${path}.${key}`, `expected one of ${keys.join(", ")}`);
    }
}

function flag(value: boolean | undefined, path: string) {
  if (value !== undefined && typeof value !== "boolean") invalid(path, "expected true or false");
  return value;
}

function text(value: unknown, path: string) {
  if (typeof value !== "string" || !value.trim()) invalid(path, "expected non-empty text");
  return value.trim();
}

// URL normalizes octal and abbreviated IPv4; it would also discard a default port.
function authority(value: unknown): Authority | undefined {
  if (typeof value !== "string" || /[^a-z0-9.:-]/i.test(value)) return;
  const [name, port, extra] = value.toLowerCase().split(":");
  if (extra !== undefined || name.length > 253 || !name.includes(".")) return;
  if (port !== undefined && (!/^[1-9]\d{0,4}$/.test(port) || +port > 65535 || port === "443"))
    return;
  if (/\.(?:\d+|0x[a-f0-9]*)$/.test(name)) {
    if (!isIPv4(name) || name === "0.0.0.0") return;
  } else {
    if (name.endsWith(".localhost")) return;
    for (const label of name.split(".")) {
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return;
      // Some Node releases leave malformed A-labels unchanged rather than rejecting the URL.
      if (label.startsWith("xn--") && !/[^\x00-\x7F]/.test(domainToUnicode(label))) return;
    }
  }
  return (port ? `${name}:${port}` : name) as Authority;
}

function list(value: unknown, path: string): asserts value is readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    invalid(path, "expected an array");
  dataProperties(value, path);
  if (Object.keys(value).length !== value.length || value.includes(undefined))
    invalid(path, "expected an array without missing items");
}

function parseHosts(value: unknown) {
  nonempty(value, "hosts");
  return value.map(
    (host, i) =>
      authority(host) ?? invalid(`hosts.${i}`, "use dotted DNS or canonical IPv4, not localhost"),
  );
}

// URL silently strips :443 and dot segments, changing exact issuer identifiers.
function https(value: unknown, path: string, base = false) {
  if (typeof value !== "string" || !value.startsWith("https://"))
    invalid(path, "use an absolute https:// URL");
  const host = authority(value.slice(8).split(/[/?#]/, 1)[0]);
  if (!host) invalid(path, "use a dotted host without credentials or :443");
  if (/[^!-~]|[\\#<>"^`{|}\[\]]|%(?![a-f0-9]{2})/i.test(value))
    invalid(path, "remove fragments and percent-encode invalid URL characters");
  if (/\/(?:\.|%2e){1,2}(?:\/|$)/i.test(value.split("?", 1)[0]))
    invalid(path, "remove dot segments");
  if (base && value.includes("?")) invalid(path, "remove the query");
  try {
    return { url: value as HttpsUrl, host, pathname: new URL(value).pathname };
  } catch {
    invalid(path, "expected a valid HTTPS URL");
  }
}

function scopeToken(token: unknown, path: string) {
  if (typeof token !== "string" || !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(token))
    invalid(path, "expected an OAuth scope token");
  return token;
}

function scopeMap<T>(
  values: Record<string, T> | undefined,
  path: string,
  parse: (value: T, field: string) => T,
) {
  if (values === undefined) return;
  fields(values, path);
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      scopeToken(key, `${path}.${key}`),
      parse(value, `${path}.${key}`),
    ]),
  );
}

function parseOAuth(oauth: OAuth, managed: boolean) {
  fields(oauth, "oauth", ["issuer", "disabled", "scopes_supported", "scopes", "scope_hints"]);
  const disabled = flag(oauth.disabled, "oauth.disabled");
  const supported = oauth.scopes_supported;
  if (supported !== undefined) {
    list(supported, "oauth.scopes_supported");
    if (supported.length && (!managed || disabled))
      invalid("oauth.scopes_supported", "requires managed OAuth metadata and enabled sign-in");
  }
  const scopes = supported?.map((token, i) => scopeToken(token, `oauth.scopes_supported.${i}`));
  return {
    scopes_supported: scopes?.length ? [...new Set(scopes)] : undefined,
    auth: {
      issuer: https(oauth.issuer, "oauth.issuer", true).url,
      disabled,
      scopes: scopeMap(oauth.scopes, "oauth.scopes", text),
      scope_hints: scopeMap(oauth.scope_hints, "oauth.scope_hints", (hint, path) => {
        fields(hint, path, ["changes", "personal_data"]);
        const { changes, personal_data } = hint;
        if (!["none", "reversible", "irreversible"].includes(changes))
          invalid(`${path}.changes`, "expected none, reversible or irreversible");
        if (typeof personal_data !== "boolean")
          invalid(`${path}.personal_data`, "expected true or false");
        return { changes, personal_data };
      }),
    },
  };
}

const standard = new Set([
  "browser-control",
  "disclosures",
  "links",
  "mediated-sign-in",
  "operations",
  "ucp",
]);
const reserved = new Set([
  "client_id",
  "client_secret",
  "client_assertion",
  "client_assertion_type",
  "grant_type",
  "resource",
  "scope",
  "sign_in_id",
  "one_time_code",
]);

function nonempty(value: unknown, path: string): asserts value is readonly unknown[] {
  list(value, path);
  if (!value.length) invalid(path, "expected a non-empty array");
}

function mediated(
  { fields: inputs, scopes: requested, ...extra }: Record<string, unknown>,
  path: string,
) {
  nonempty(inputs, path + ".fields");
  nonempty(requested, path + ".scopes");
  const names = new Set<string>();
  const credentials = inputs.map((field, i) => {
    const key = path + ".fields." + i;
    fields(field, key, ["name", "label", "secret"]);
    const { name, secret } = field;
    if (
      typeof name !== "string" ||
      !/^[A-Za-z0-9._-]+$/.test(name) ||
      reserved.has(name) ||
      names.has(name)
    )
      invalid(key + ".name", "expected a unique, non-reserved OAuth parameter name");
    names.add(name);
    if (typeof secret !== "boolean") invalid(key + ".secret", "expected true or false");
    return { name, label: text(field.label, key + ".label"), secret };
  });
  const scopes = requested.map((value, i) => scopeToken(value, path + ".scopes." + i));
  return { ...jsonObject(extra, path), fields: credentials, scopes };
}

// JSON.stringify invokes toJSON hooks and silently turns holes and non-finite numbers into null.
function json(value: unknown, path: string, parents = new Set<object>()): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object" || parents.has(value)) invalid(path, "expected plain JSON data");
  parents.add(value);
  let parsed: Json;
  if (Array.isArray(value)) {
    list(value, path);
    parsed = Array.from(value, (item, i) => json(item, path + "." + i, parents));
  } else {
    fields(value, path);
    parsed = jsonObject(value, path, parents);
  }
  parents.delete(value);
  return parsed;
}

function jsonObject(value: Record<string, unknown>, path: string, parents = new Set<object>()) {
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, json(item, path + "." + key, parents)]),
  );
}

function parseExtensions(
  extensions: NonNullable<PoppyOptions["extensions"]>,
  signIn: boolean,
  join: HttpsUrl | undefined,
) {
  fields(extensions, "extensions");
  return Object.fromEntries(
    Object.entries(extensions).map(([name, entries]) => {
      const path = "extensions." + name;
      const prefix = /^([^/:]+)\/[\x21-\x7e]+$/.exec(name)?.[1];
      if (!standard.has(name) && !(prefix && authority(prefix) && !isIPv4(prefix)))
        invalid(path, "use a standard name or a domain/name");
      if (name === "mediated-sign-in" && !signIn) invalid(path, "requires enabled sign-in");
      nonempty(entries, path);
      const versions = new Set<string>();
      const declarations = entries.map((entry, i) => {
        const key = path + "." + i;
        fields(entry, key);
        const { version, endpoint, ...extra } = entry;
        if (typeof version !== "string" || !/^[1-9]\d*$/.test(version) || versions.has(version))
          invalid(key + ".version", "expected distinct major versions");
        versions.add(version);
        const browser =
          (name === "operations" && version === "3" && endpoint !== undefined) ||
          (name === "browser-control" && version === "1");
        if (browser && !join) invalid(key, "requires web.browser_session_endpoint");
        const data =
          name === "mediated-sign-in" && version === "1"
            ? mediated(extra, key)
            : jsonObject(extra, key);
        return {
          ...data,
          version,
          endpoint: endpoint === undefined ? undefined : https(endpoint, key + ".endpoint").url,
        };
      });
      return [name, declarations];
    }),
  );
}

function parseVersions(versions: Record<string, string>, hosts: Authority[]) {
  fields(versions, "supported_versions");
  return Object.fromEntries(
    Object.entries(versions).map(([version, value]) => {
      const path = "supported_versions." + version;
      if (!/^\d+\.\d+$/.test(version) || version === "1.0")
        invalid(path, "expected another major.minor version");
      const { url, host, pathname } = https(value, path);
      if (hosts.some((domain) => domain !== host))
        invalid(path, "requires a single matching serving host");
      const target = pathname.replace(/\/$/, "");
      if (target === discoveryPath || target === metadataPath)
        invalid(path, "must refer to a separate version document");
      return [version, url];
    }),
  );
}

function parseAgent(
  agent: NonNullable<PoppyOptions["agent"]>,
  signIn: boolean,
  hosts: Authority[],
  ucp: boolean,
) {
  fields(agent, "agent", ["protocols"]);
  const entries = agent.protocols;
  nonempty(entries, "agent.protocols");
  const protocols = entries.map((protocol, i) => {
    const path = "agent.protocols." + i;
    fields(protocol, path, ["type", "description", "endpoint", "access"]);
    const type = text(protocol.type, path + ".type");
    const endpoint = https(protocol.endpoint, path + ".endpoint").url;
    if (type === "ucp") {
      if (!ucp) invalid(path + ".type", "UCP Ask requires extensions.ucp");
      if (hosts.some((host) => endpoint !== `https://${host}/.well-known/ucp`))
        invalid(path + ".endpoint", "expected the serving host's /.well-known/ucp profile");
    }
    const { access } = protocol;
    if (access !== undefined) {
      if (type !== "poppy" || !["session", "signed_in"].includes(access))
        invalid(path + ".access", "expected session or signed_in on a poppy protocol");
      if (access === "signed_in" && !signIn) invalid(path + ".access", "requires enabled sign-in");
    }
    return {
      type,
      access,
      description: text(protocol.description, path + ".description"),
      endpoint,
    };
  });
  return { protocols };
}

export function parseOptions(options: PoppyOptions) {
  fields(options, "poppy", [
    "protocol_version",
    "supported_versions",
    "organization",
    "enabled",
    "hosts",
    "manageOAuthRoute",
    "web",
    "apis",
    "agent",
    "tasks",
    "extensions",
    "oauth",
  ]);
  const {
    protocol_version = "1.0",
    organization,
    web = {},
    apis,
    agent,
    tasks,
    extensions,
    oauth,
    supported_versions,
  } = options;
  if (protocol_version !== "1.0") invalid("protocol_version", "expected 1.0");
  fields(organization, "organization", ["name", "domain", "logo_uri"]);
  const domain =
    authority(organization.domain) ??
    invalid(
      "organization.domain",
      "use dotted DNS or canonical IPv4 without scheme, path or :443; not localhost",
    );
  const hosts = options.hosts === undefined ? [domain] : parseHosts(options.hosts);
  const enabled = flag(options.enabled, "enabled") ?? true;
  const manageOAuthRoute =
    flag(options.manageOAuthRoute, "manageOAuthRoute") ?? (oauth ? true : undefined);
  const identity = {
    name: text(organization.name, "organization.name"),
    logo_uri:
      organization.logo_uri === undefined
        ? undefined
        : https(organization.logo_uri, "organization.logo_uri").url,
  };
  const authConfig = oauth === undefined ? undefined : parseOAuth(oauth, !!manageOAuthRoute);
  const auth = authConfig?.auth;
  const signIn = !!auth && !auth.disabled;
  if (tasks !== undefined) fields(tasks, "tasks", ["endpoint"]);
  fields(web, "web", ["disabled", "unscoped", "browser_session_endpoint"]);
  const disabled = flag(web.disabled, "web.disabled");
  const unscoped = flag(web.unscoped, "web.unscoped");
  const endpoint =
    web.browser_session_endpoint === undefined
      ? undefined
      : https(web.browser_session_endpoint, "web.browser_session_endpoint", true).url;
  if (endpoint?.endsWith("/")) invalid("web.browser_session_endpoint", "remove the trailing slash");
  if (unscoped && !endpoint) invalid("web.unscoped", "set web.browser_session_endpoint");
  if (apis !== undefined) list(apis, "apis");
  const interfaces = apis?.map((api, i) => {
    const path = `apis.${i}`;
    fields(api, path, ["type", "url", "description"]);
    const { type } = api;
    if (type !== "openapi" && type !== "mcp") invalid(`${path}.type`, "expected openapi or mcp");
    return {
      type,
      url: https(api.url, `${path}.url`).url,
      description: text(api.description, `${path}.description`),
    };
  });
  if (disabled && (endpoint || (!interfaces?.length && !agent)))
    invalid("web.disabled", "list an API or agent and remove browser_session_endpoint");
  const features =
    extensions === undefined ? undefined : parseExtensions(extensions, signIn, endpoint);
  const discovery = {
    protocol_version,
    supported_versions:
      supported_versions === undefined ? undefined : parseVersions(supported_versions, hosts),
    auth,
    agent: agent === undefined ? undefined : parseAgent(agent, signIn, hosts, !!features?.ucp),
    tasks:
      tasks === undefined ? undefined : { endpoint: https(tasks.endpoint, "tasks.endpoint").url },
    extensions: features,
    web: { disabled, unscoped, browser_session_endpoint: endpoint },
    apis: interfaces?.length ? interfaces : undefined,
  };
  const documents = new Map<
    string,
    { readonly discovery: string; readonly metadata: string | undefined }
  >();
  if (enabled)
    for (const domain of hosts) {
      const response = {
        discovery: JSON.stringify({ ...discovery, organization: { ...identity, domain } }),
        metadata:
          auth && manageOAuthRoute
            ? JSON.stringify({
                resource: "https://" + domain,
                authorization_servers: [auth.issuer],
                scopes_supported: authConfig?.scopes_supported,
              })
            : undefined,
      };
      documents.set(domain, response);
      if (!domain.includes(":")) documents.set(domain + ":443", response);
    }
  return {
    lookup: (host: string) => documents.get(host.toLowerCase()),
    manageOAuthRoute,
  };
}
