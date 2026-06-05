/**
 * AppNavigator — root React Navigation stack for NHAI FaceGuard.
 *
 * All screens use headerShown: false so each screen renders its own header
 * with NHAI-branded styling.
 *
 * The RootStackParamList is the single source of truth for type-safe
 * navigation.  Screens import it from this module rather than redefining it
 * locally (except HomeScreen, which was created first and still exports its own
 * copy — AppNavigator re-exports it as a canonical alias).
 */

import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createStackNavigator } from '@react-navigation/stack';
import { HomeScreen } from '../screens/HomeScreen';
import { AttendanceScreen } from '../screens/AttendanceScreen';
import { EnrollmentScreen } from '../screens/EnrollmentScreen';
import { AttendanceLogScreen } from '../screens/AttendanceLogScreen';
import { SettingsScreen } from '../screens/SettingsScreen';

// ── Route param types ─────────────────────────────────────────────────────────

export type RootStackParamList = {
  Home: undefined;
  Attendance: undefined;
  Enrollment: undefined;
  AttendanceLog: undefined;
  Settings: undefined;
};

// ── Navigator ─────────────────────────────────────────────────────────────────

const Stack = createStackNavigator<RootStackParamList>();

export function AppNavigator(): React.ReactElement {
  return (
    <NavigationContainer>
      <Stack.Navigator
        initialRouteName="Home"
        screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Home"          component={HomeScreen} />
        <Stack.Screen name="Attendance"    component={AttendanceScreen} />
        <Stack.Screen name="Enrollment"    component={EnrollmentScreen} />
        <Stack.Screen name="AttendanceLog" component={AttendanceLogScreen} />
        <Stack.Screen name="Settings"      component={SettingsScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
