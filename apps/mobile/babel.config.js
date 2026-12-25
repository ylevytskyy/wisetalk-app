module.exports = function babelConfig(api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      [
        'react-native-unistyles/plugin',
        {
          // Files under apps/mobile/src are processed. Workspace libs (libs/ui/*) are outside
          // that root, so files that import Unistyles are forced through the plugin as well.
          root: 'src',
          autoProcessImports: ['react-native-unistyles'],
        },
      ],
    ],
  };
};
