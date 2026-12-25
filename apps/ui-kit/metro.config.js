const fs = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');
const { withStorybook } = require('@storybook/react-native/metro/withStorybook');

const workspaceRoot = path.resolve(__dirname, '../..');
const { paths } = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'tsconfig.base.json'), 'utf8')).compilerOptions;

// Metro does not read tsconfig.base.json; map the @wisetalk/ui-* aliases to their sources (as apps/mobile does).
const aliases = new Map(
  Object.entries(paths)
    .filter(([name]) => name.startsWith('@wisetalk/ui-'))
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

// Generates .rnstorybook/storybook.requires.ts from the stories globs on every Metro run.
module.exports = withStorybook(config, { enabled: true, configPath: path.join(__dirname, '.rnstorybook') });
