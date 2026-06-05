/**
 * FaceOverlay — SVG overlay rendered on top of the camera preview.
 *
 * Visual elements:
 *   1. Semi-transparent dark mask with an oval "window" cut out — guides the
 *      user to position their face correctly.
 *   2. Dynamic bounding box drawn around the detected face:
 *        • Green (#00C853) when the face passes detection.
 *        • Red   (#D50000) when the face is rejected / too small.
 *   3. Three status-indicator dots at the bottom:
 *        Detection ● Liveness ● Recognition ●
 *        Colors: gray = pending, yellow = processing, green = pass, red = fail.
 *
 * The bounding box coordinates arrive as normalised [0, 1] values from
 * BlazeFaceDetector.  They are scaled to screen pixels here.
 */

import React from 'react';
import { View, StyleSheet, Dimensions } from 'react-native';
import Svg, {
  Ellipse,
  Rect,
  Circle,
  Defs,
  Mask,
  Text as SvgText,
} from 'react-native-svg';
import type { BoundingBox } from '../ml/BlazeFaceDetector';

// ── Types ─────────────────────────────────────────────────────────────────────

export type DotStatus = 'pending' | 'processing' | 'pass' | 'fail';

type Props = {
  /** Normalised [0, 1] bounding box from BlazeFace. Null = no face detected. */
  faceBox?: BoundingBox | null;
  /** Pipeline stage statuses */
  detectionStatus?: DotStatus;
  livenessStatus?: DotStatus;
  recognitionStatus?: DotStatus;
  /** Actual camera frame dimensions (used to scale normalised coords). */
  frameWidth?: number;
  frameHeight?: number;
};

// ── Constants ─────────────────────────────────────────────────────────────────

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

/** Oval guide dimensions — centred on screen. */
const OVAL_RX = SCREEN_W * 0.38;
const OVAL_RY = SCREEN_W * 0.50;
const OVAL_CX = SCREEN_W / 2;
const OVAL_CY = SCREEN_H * 0.42;

/** Status dot config */
const DOT_RADIUS = 8;
const DOT_LABELS = ['Detection', 'Liveness', 'Recognition'] as const;

function dotColor(status: DotStatus): string {
  switch (status) {
    case 'pending':    return '#9E9E9E';
    case 'processing': return '#FFC107';
    case 'pass':       return '#00C853';
    case 'fail':       return '#D50000';
  }
}

// ── Component ─────────────────────────────────────────────────────────────────

export function FaceOverlay({
  faceBox,
  detectionStatus = 'pending',
  livenessStatus = 'pending',
  recognitionStatus = 'pending',
  frameWidth = SCREEN_W,
  frameHeight = SCREEN_H,
}: Props): React.ReactElement {
  // Scale normalised face-box coords to screen pixels.
  const scaleX = SCREEN_W / frameWidth;
  const scaleY = SCREEN_H / frameHeight;

  const boxX      = faceBox ? faceBox.x1 * frameWidth  * scaleX : 0;
  const boxY      = faceBox ? faceBox.y1 * frameHeight * scaleY : 0;
  const boxWidth  = faceBox ? (faceBox.x2 - faceBox.x1) * frameWidth  * scaleX : 0;
  const boxHeight = faceBox ? (faceBox.y2 - faceBox.y1) * frameHeight * scaleY : 0;

  // Box stroke: green for a live detected face, red when rejected.
  const boxStroke = detectionStatus === 'pass' ? '#00C853' : '#D50000';
  const showBox   = faceBox != null && (detectionStatus === 'pass' || detectionStatus === 'fail');

  const statuses: DotStatus[] = [detectionStatus, livenessStatus, recognitionStatus];

  // Dot bar layout: evenly spaced across screen width.
  const barY      = SCREEN_H * 0.88;
  const dotSpacing = SCREEN_W / (DOT_LABELS.length + 1);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width={SCREEN_W} height={SCREEN_H}>
        <Defs>
          {/* Mask: white everywhere EXCEPT the oval — creates the cutout effect. */}
          <Mask id="ovalMask" x="0" y="0" width={SCREEN_W} height={SCREEN_H}>
            {/* White background = mask is active (dark overlay visible) */}
            <Rect x="0" y="0" width={SCREEN_W} height={SCREEN_H} fill="white" />
            {/* Black oval = punches hole through the overlay */}
            <Ellipse cx={OVAL_CX} cy={OVAL_CY} rx={OVAL_RX} ry={OVAL_RY} fill="black" />
          </Mask>
        </Defs>

        {/* Semi-transparent dark overlay with oval cutout */}
        <Rect
          x="0"
          y="0"
          width={SCREEN_W}
          height={SCREEN_H}
          fill="rgba(0,0,0,0.55)"
          mask="url(#ovalMask)"
        />

        {/* Oval guide border — always visible */}
        <Ellipse
          cx={OVAL_CX}
          cy={OVAL_CY}
          rx={OVAL_RX}
          ry={OVAL_RY}
          fill="none"
          stroke="rgba(255,255,255,0.6)"
          strokeWidth={2}
          strokeDasharray="8 6"
        />

        {/* Dynamic bounding box around detected face */}
        {showBox && (
          <Rect
            x={boxX}
            y={boxY}
            width={boxWidth}
            height={boxHeight}
            fill="none"
            stroke={boxStroke}
            strokeWidth={3}
            rx={6}
            ry={6}
          />
        )}

        {/* Pipeline status dots + labels */}
        {DOT_LABELS.map((label, idx) => {
          const cx = dotSpacing * (idx + 1);
          const cy = barY;
          const color = dotColor(statuses[idx]);
          return (
            <React.Fragment key={label}>
              <Circle cx={cx} cy={cy} r={DOT_RADIUS} fill={color} />
              <SvgText
                x={cx}
                y={cy + DOT_RADIUS + 14}
                textAnchor="middle"
                fontSize="11"
                fill="#FFFFFF"
                fontWeight="600">
                {label}
              </SvgText>
            </React.Fragment>
          );
        })}
      </Svg>
    </View>
  );
}

StyleSheet.create({});
