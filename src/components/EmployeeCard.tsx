/**
 * EmployeeCard — compact information card for a single enrolled employee.
 *
 * Displays:
 *   - Employee full name
 *   - NHAI employee ID
 *   - Role badge (colored chip)
 *   - Enrollment date (formatted DD/MM/YYYY)
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';

// ── Types ─────────────────────────────────────────────────────────────────────

type Employee = {
  id: string;
  nhaiId: string;
  name: string;
  role: string;
  enrolledAt: number; // Unix epoch milliseconds
};

type Props = {
  employee: Employee;
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/**
 * Derive a consistent accent color from the role string so that different
 * roles are visually distinguishable without a lookup table.
 */
function roleColor(role: string): string {
  const colors = [
    '#1565C0', // deep blue
    '#2E7D32', // forest green
    '#6A1B9A', // purple
    '#C62828', // dark red
    '#00695C', // teal
    '#EF6C00', // amber
  ];
  let hash = 0;
  for (let i = 0; i < role.length; i++) {
    hash = (hash * 31 + role.charCodeAt(i)) & 0xffffffff;
  }
  return colors[Math.abs(hash) % colors.length];
}

// ── Component ─────────────────────────────────────────────────────────────────

export function EmployeeCard({ employee }: Props): React.ReactElement {
  const accentColor = roleColor(employee.role);

  return (
    <View style={[styles.card, { borderLeftColor: accentColor }]}>
      {/* Name */}
      <Text style={styles.name} numberOfLines={1}>
        {employee.name}
      </Text>

      {/* NHAI ID */}
      <Text style={styles.nhaiId}>ID: {employee.nhaiId}</Text>

      {/* Bottom row: role badge + enrollment date */}
      <View style={styles.bottomRow}>
        <View style={[styles.roleBadge, { backgroundColor: accentColor }]}>
          <Text style={styles.roleText} numberOfLines={1}>
            {employee.role}
          </Text>
        </View>
        <Text style={styles.enrolledAt}>
          Enrolled {formatDate(employee.enrolledAt)}
        </Text>
      </View>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderLeftWidth: 4,
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.10,
    shadowRadius: 3,
    marginVertical: 6,
  },
  name: {
    fontSize: 17,
    fontWeight: '700',
    color: '#1A1A2E',
    marginBottom: 2,
  },
  nhaiId: {
    fontSize: 13,
    color: '#607080',
    fontVariant: ['tabular-nums'],
    marginBottom: 10,
  },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  roleBadge: {
    borderRadius: 6,
    paddingVertical: 3,
    paddingHorizontal: 10,
    maxWidth: '55%',
  },
  roleText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  enrolledAt: {
    fontSize: 12,
    color: '#8090A0',
    fontVariant: ['tabular-nums'],
  },
});
