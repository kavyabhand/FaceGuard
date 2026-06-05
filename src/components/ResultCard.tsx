/**
 * ResultCard — full-screen result overlay displayed after a biometric pipeline run.
 *
 * Result types and their visual treatment:
 *   success      → green (#1B5E20),  checkmark icon,  employee name + role + timestamp
 *   spoof        → red   (#B71C1C),  lock icon,       "Fraudulent attempt logged"
 *   no_match     → orange (#E65100), question icon,   "Face not recognized. Contact supervisor."
 *   quality_fail → yellow (#F57F17), camera icon,     "Low image quality. Try again."
 *
 * Auto-dismisses after 3 000 ms via a setTimeout.
 * The parent may also dismiss early by tapping the card.
 */

import React, { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Dimensions,
  TouchableOpacity,
} from 'react-native';

// ── Types ─────────────────────────────────────────────────────────────────────

export type ResultType = 'success' | 'spoof' | 'no_match' | 'quality_fail';

type Props = {
  type: ResultType;
  employeeName?: string;
  /** Unix-epoch milliseconds */
  timestamp?: number;
  /** MiniFASNet liveness score (0 – 1) */
  livenessScore?: number;
  /** Cosine similarity score (0 – 1) */
  recognitionScore?: number;
  onDismiss: () => void;
};

// ── Config per result type ────────────────────────────────────────────────────

type ResultConfig = {
  backgroundColor: string;
  accentColor: string;
  title: string;
  subtitle: string;
  icon: string;
};

const RESULT_CONFIG: Record<ResultType, ResultConfig> = {
  success: {
    backgroundColor: '#1B5E20',
    accentColor: '#69F0AE',
    title: 'Access Granted',
    subtitle: 'Attendance recorded successfully.',
    icon: '✓',
  },
  spoof: {
    backgroundColor: '#B71C1C',
    accentColor: '#FF8A80',
    title: 'Spoof Detected',
    subtitle: 'Fraudulent attempt logged.',
    icon: '🔒',
  },
  no_match: {
    backgroundColor: '#E65100',
    accentColor: '#FFD180',
    title: 'Not Recognized',
    subtitle: 'Face not recognized. Contact supervisor.',
    icon: '?',
  },
  quality_fail: {
    backgroundColor: '#F57F17',
    accentColor: '#FFE57F',
    title: 'Low Quality',
    subtitle: 'Low image quality. Try again.',
    icon: '⊙',
  },
};

const AUTO_DISMISS_MS = 3000;

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return `${date}  ${time}`;
}

function scoreLabel(score: number): string {
  return `${(score * 100).toFixed(1)}%`;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ResultCard({
  type,
  employeeName,
  timestamp,
  livenessScore,
  recognitionScore,
  onDismiss,
}: Props): React.ReactElement {
  const cfg = RESULT_CONFIG[type];

  // Auto-dismiss after 3 s
  useEffect(() => {
    const timer = setTimeout(() => {
      onDismiss();
    }, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [onDismiss]);

  return (
    <TouchableOpacity
      style={[styles.overlay, { backgroundColor: cfg.backgroundColor }]}
      onPress={onDismiss}
      activeOpacity={0.95}
      accessibilityRole="button"
      accessibilityLabel="Dismiss result">
      {/* Icon */}
      <View style={[styles.iconCircle, { borderColor: cfg.accentColor }]}>
        <Text style={[styles.iconText, { color: cfg.accentColor }]}>
          {cfg.icon}
        </Text>
      </View>

      {/* Title */}
      <Text style={[styles.title, { color: cfg.accentColor }]}>{cfg.title}</Text>

      {/* Employee name (success only, or when available) */}
      {type === 'success' && employeeName ? (
        <Text style={styles.employeeName}>{employeeName}</Text>
      ) : null}

      {/* Subtitle */}
      <Text style={styles.subtitle}>{cfg.subtitle}</Text>

      {/* Timestamp */}
      {timestamp != null ? (
        <Text style={styles.metaText}>{formatTimestamp(timestamp)}</Text>
      ) : null}

      {/* Scores row (success only) */}
      {type === 'success' && (livenessScore != null || recognitionScore != null) ? (
        <View style={styles.scoresRow}>
          {livenessScore != null ? (
            <View style={styles.scoreChip}>
              <Text style={styles.scoreChipLabel}>Liveness</Text>
              <Text style={styles.scoreChipValue}>{scoreLabel(livenessScore)}</Text>
            </View>
          ) : null}
          {recognitionScore != null ? (
            <View style={styles.scoreChip}>
              <Text style={styles.scoreChipLabel}>Match</Text>
              <Text style={styles.scoreChipValue}>{scoreLabel(recognitionScore)}</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Dismiss hint */}
      <Text style={styles.dismissHint}>Tap to dismiss</Text>
    </TouchableOpacity>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: SCREEN_W,
    height: SCREEN_H,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    zIndex: 100,
  },
  iconCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: 4,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
  },
  iconText: {
    fontSize: 42,
    fontWeight: '900',
  },
  title: {
    fontSize: 32,
    fontWeight: '900',
    textAlign: 'center',
    letterSpacing: 1,
    marginBottom: 8,
  },
  employeeName: {
    fontSize: 22,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 16,
    color: 'rgba(255,255,255,0.80)',
    textAlign: 'center',
    marginBottom: 12,
    lineHeight: 24,
  },
  metaText: {
    fontSize: 13,
    color: 'rgba(255,255,255,0.55)',
    marginBottom: 20,
    fontVariant: ['tabular-nums'],
  },
  scoresRow: {
    flexDirection: 'row',
    gap: 16,
    marginBottom: 32,
  },
  scoreChip: {
    backgroundColor: 'rgba(0,0,0,0.25)',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  scoreChipLabel: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.65)',
    fontWeight: '600',
    marginBottom: 2,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  scoreChipValue: {
    fontSize: 18,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  dismissHint: {
    fontSize: 12,
    color: 'rgba(255,255,255,0.35)',
    marginTop: 16,
  },
});
