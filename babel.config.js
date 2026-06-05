/**
 * Babel configuration for NHAI FaceGuard.
 *
 * react-native-worklets-core/plugin must be listed LAST in the plugins array
 * so that it can correctly wrap worklet functions that are already transformed
 * by the other Babel passes.
 */
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [
    '@babel/plugin-transform-optional-chaining',
    '@babel/plugin-transform-nullish-coalescing-operator',
    'react-native-worklets-core/plugin',
  ],
};
