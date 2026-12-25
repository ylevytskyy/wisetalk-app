import { generateFiles, joinPathFragments, type Tree } from '@nx/devkit';

export interface ServiceGeneratorSchema {
  /** Project name, `svc-<domain>`. */
  name: string;
  /** gRPC port; default: derived from the name in 4200-4999. */
  grpcPort?: number;
}

// `svc-` + lowercase words joined by `-`; the domain part becomes a Postgres schema (and `svc_<domain>` a role), so it must be a valid identifier.
const SERVICE_NAME = /^svc-[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const MAX_IDENT = 63;

// The local stack owns 4100-4119 (infra/docker-compose.yml; svc-echo serves on 4110). Generated services default to 4200-4999.
const STACK_PORTS = { low: 4100, high: 4119 };
const DEFAULT_PORTS = { base: 4200, span: 800 };

/** FNV-1a of the name, folded into the default range: stable across runs and machines. */
function defaultGrpcPort(name: string): number {
  let hash = 0x811c9dc5;
  for (const ch of name) hash = Math.imul(hash ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return DEFAULT_PORTS.base + (hash % DEFAULT_PORTS.span);
}

function checkGrpcPort(port: number): void {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || (port >= STACK_PORTS.low && port <= STACK_PORTS.high)) {
    throw new Error(`Invalid gRPC port ${port}: use an integer in 1024-65535 outside the stack block ${STACK_PORTS.low}-${STACK_PORTS.high}`);
  }
}

const RESERVED_SCHEMAS = /^(pg_.*|public|information_schema)$/;

/** Schemas already declared by the services in apps/ (`export const SCHEMA = '...'` in src/schema.ts), by project directory. */
function usedSchemas(tree: Tree): Map<string, string> {
  const used = new Map<string, string>();
  for (const dir of tree.children('apps')) {
    const schema = /export const SCHEMA = '([a-z0-9_]+)'/.exec(tree.read(joinPathFragments('apps', dir, 'src/schema.ts'), 'utf-8') ?? '')?.[1];
    if (schema !== undefined) used.set(schema, joinPathFragments('apps', dir));
  }
  return used;
}

export async function serviceGenerator(tree: Tree, options: ServiceGeneratorSchema): Promise<void> {
  const { name } = options;
  if (!SERVICE_NAME.test(name) || name.length > MAX_IDENT) {
    throw new Error(`Invalid service name "${name}": use svc-<domain>, lowercase letters, digits and single hyphens, starting with a letter, at most ${MAX_IDENT} characters`);
  }
  const root = joinPathFragments('apps', name);
  if (tree.exists(root)) throw new Error(`${root} already exists`);
  const domain = name.slice('svc-'.length);
  const schema = domain.replaceAll('-', '_');
  if (RESERVED_SCHEMAS.test(schema)) throw new Error(`Invalid service name "${name}": reserved schema name "${schema}" in Postgres`);
  const taken = usedSchemas(tree).get(schema);
  if (taken !== undefined) throw new Error(`Invalid service name "${name}": schema "${schema}" is already used by ${taken}`);
  const grpcPort = options.grpcPort ?? defaultGrpcPort(name);
  checkGrpcPort(grpcPort);
  const substitutions = {
    name,
    fileName: domain,
    className: domain.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(''),
    schema,
    role: `svc_${schema}`,
    envPrefix: `SVC_${schema.toUpperCase()}`,
    grpcPort,
  };
  generateFiles(tree, joinPathFragments(import.meta.dirname, 'files'), root, substitutions);
}

export default serviceGenerator;
