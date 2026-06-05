/**
 * LivenessChallenge — active liveness challenge UI overlay.
 *
 * Renders when an active liveness challenge is in progress.
 * Two challenge types are supported:
 *
 *   blink      → animated pulsing eye icon with "BLINK ONCE" instruction
 *   head_turn  → rotating arrow animation with "TURN YOUR HEAD SLIGHTLY"
 *
 * The countdown timer counts down from CONFIG.ACTIVE_LIVENESS_TIMEOUT_MS / 1000
 * to 0.  When timeRemaining reaches 0, onTimeout() is fired exactly once.
 */

import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Animated, Easing } from 'react-native';
import { CONFIG } from '../constants/config';

// ── Types ─────────────────────────────────────────────────────────────────────

type Props = {
  challenge: 'blink' | 'head_turn';
  /** Remaining time in seconds (integer), counted down by the parent. */
  timeRemaining: number;
  /** Called once when timeRemaining hits zero. */
  onTimeout: () => void;
};

// ── Component ─────────────────────────────────────────────────────────────────

export function LivenessChallenge({
  challenge,
  timeRemaining,
  onTimeout,
}: Props): React.ReactElement {
  // Track whether onTimeout has already been fired to prevent double-calls.
  const timeoutFiredRef = useRef(false);

  // Animated values
  const pulseAnim  = useRef(new Animated.Value(1)).current;
  const rotateAnim = useRef(new Animated.Value(0)).current;

  // ── Fire onTimeout exactly once ──────────────────────────────────────────
  useEffect(() => {
    if (timeRemaining <= 0 && !timeoutFiredRef.current) {
      timeoutFiredRef.current = true;
      onTimeout();
    }
  }, [timeRemaining, onTimeout]);

  // ── Pulsing eye animation (blink challenge) ──────────────────────────────
  useEffect(() => {
    if (challenge !== 'blink') return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.25,
          duration: 600,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 600,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [challenge, pulseAnim]);

  // ── Rotating arrow animation (head_turn challenge) ───────────────────────
  useEffect(() => {
    if (challenge !== 'head_turn') return;
    const loop = Animated.loop(
      Animated.timing(rotateAnim, {
        toValue: 1,
        duration: 1400,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [challenge, rotateAnim]);

  const rotateInterpolation = rotateAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  // ── Countdown color: green → yellow → red ───────────────────────────────
  const totalSeconds = Math.ceil(CONFIG.ACTIVE_LIVENESS_TIMEOUT_MS / 1000);
  let timerColor = '#00C853';
  if (timeRemaining <= Math.floor(totalSeconds * 0.4)) {
    timerColor = '#D50000';
  } else if (timeRemaining <= Math.floor(totalSeconds * 0.7)) {
    timerColor = '#FFC107';
  }

  const instructionText =
    challenge === 'blink' ? 'BLINK ONCE' : 'TURN YOUR HEAD SLIGHTLY';

  return (
    <View style={styles.container}>
      {/* Icon area */}
      <View style={styles.iconWrapper}>
        {challenge === 'blink' ? (
          <Animated.View
            style={[styles.eyeIconContainer, { transform: [{ scale: pulseAnim }] }]}>
            {/* Simple eye rendered with nested Views */}
            <View style={styles.eyeOuter}>
              <View style={styles.eyePupil} />
            </View>
          </Animated.View>
        ) : (
          <Animated.View
            style={[
              styles.arrowContainer,
              { transform: [{ rotate: rotateInterpolation }] },
            ]}>
            {/* Arrow shape: a bar + arrowhead made from rotated views */}
            <View style={styles.arrowShaft} />
            <View style={styles.arrowHead} />
          </Animated.View>
        )}
      </View>

      {/* Instruction */}
      <Text style={styles.instruction}>{instructionText}</Text>

      {/* Countdown timer */}
      <View style={[styles.timerBadge, { borderColor: timerColor }]}>
        <Text style={[styles.timerText, { color: timerColor }]}>
          {Math.max(0, timeRemaining)}
        </Text>
      </View>

      {/* Sub-label */}
      <Text style={styles.subLabel}>
        {challenge === 'blink'
          ? 'Close both eyes and open them'
          : 'Slowly turn your head left or right'}
      </Text>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 24,
    paddingHorizontal: 32,
    backgroundColor: 'rgba(10, 22, 40, 0.88)',
    borderRadius: 20,
    marginHorizontal: 24,
  },
  iconWrapper: {
    width: 80,
    height: 80,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  // Eye icon
  eyeIconContainer: {
    width: 72,
    height: 72,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyeOuter: {
    width: 64,
    height: 36,
    borderRadius: 18,
    borderWidth: 4,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyePupil: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#FFFFFF',
  },
  // Arrow icon
  arrowContainer: {
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrowShaft: {
    position: 'absolute',
    width: 44,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#FFFFFF',
  },
  arrowHead: {
    position: 'absolute',
    right: 6,
    width: 18,
    height: 18,
    borderTopWidth: 6,
    borderRightWidth: 6,
    borderColor: '#FFFFFF',
    transform: [{ rotate: '45deg' }],
  },
  // Instruction text
  instruction: {
    fontSize: 22,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
    letterSpacing: 1.5,
    marginBottom: 16,
  },
  // Countdown badge
  timerBadge: {
    width: 60,
    height: 60,
    borderRadius: 30,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  timerText: {
    fontSize: 26,
    fontWeight: '900',
  },
  // Sub-label
  subLabel: {
    fontSize: 13,
    color: '#AAB4C8',
    textAlign: 'center',
    lineHeight: 20,
  },
});
