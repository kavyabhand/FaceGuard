import 'react-native-gesture-handler';
import 'react-native-get-random-values';
import { AppRegistry } from 'react-native';
import { Buffer } from 'buffer';
import App from './src/App';
import { name as appName } from './app.json';

// Ensure Buffer is available for Base64 helpers in React Native.
global.Buffer = global.Buffer ?? Buffer;

AppRegistry.registerComponent(appName, () => App);
