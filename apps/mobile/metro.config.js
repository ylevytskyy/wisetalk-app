const fs = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const workspaceRoot = path.resolve(__dirname, '../..');
const { paths } = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'tsconfig.base.json'), 'utf8')).compilerOptions;

// Metro does not read tsconfig.base.json; map the @wisetalk/* aliases to their sources.
// client-crypto and its native module live outside this app's node_modules, so Metro cannot find them by name.
const aliased = (name) => /^@wisetalk\/(ui|client|features)-/.test(name) || name === '@wisetalk/crypto-native';
const aliases = new Map(
  Object.entries(paths)
    .filter(([name]) => aliased(name))
    .map(([name, [target]]) => [name, path.join(workspaceRoot, target)]),
);

const config = getDefaultConfig(__dirname);

config.watchFolders = [...new Set([...(config.watchFolders ?? []), path.join(workspaceRoot, 'libs')])];

const upstreamResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const filePath = aliases.get(moduleName);
  if (filePath) {
    return { type: 'sourceFile', filePath };
  }
  return (upstreamResolveRequest ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
