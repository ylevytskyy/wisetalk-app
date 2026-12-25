module.exports = function babelConfig(api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      [
        'react-native-unistyles/plugin',
        {
          // Same as apps/mobile: libs/ui/* sit outside `root`, so files that import Unistyles are forced through.
          root: 'src',
          autoProcessImports: ['react-native-unistyles'],
        },
      ],
    ],
  };
};
