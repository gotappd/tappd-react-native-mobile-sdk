/**
 * Page buttons for multi-page in-app messages: the eight designed styles of the web SDK
 * (packages/web-sdk/src/pageNav.ts) in React Native. config.pageNavigation picks the style;
 * without it the renderer keeps its classic Previous / Next buttons.
 * Icons are drawn with Views, so the SDK needs no SVG dependency.
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View, type ViewStyle } from 'react-native';
import type { InAppMessageConfig } from '../types/inAppMessage';
import { shouldShowIamCloseButton } from '../resolveIamCanvasLayout';

export type IamPageNavStyle = 'buttons' | 'arrows_dots' | 'dots' | 'progress' | 'steps' | 'sides' | 'links' | 'hidden';

const STYLES: IamPageNavStyle[] = ['buttons', 'arrows_dots', 'dots', 'progress', 'steps', 'sides', 'links', 'hidden'];

export const DEFAULT_PAGE_NAV_COLORS = {
  fill: '#111827',
  text: '#ffffff',
  outline: '#d9d4cc',
  ink: '#4b5563',
  dot: '#d6d1c9',
};

/** Content padding beside the side arrows. */
export const SIDE_NAV_INSET = 54;

export function pageNavStyleOf(config: InAppMessageConfig | any): IamPageNavStyle | null {
  const s = config?.pageNavigation?.style;
  return typeof s === 'string' && (STYLES as string[]).includes(s) ? (s as IamPageNavStyle) : null;
}

/** Extra horizontal padding for the scroll body when side arrows are on. */
export function pageNavContentInset(config: InAppMessageConfig | any): ViewStyle | null {
  const count = config?.pages?.length || 0;
  if (count <= 1 || config?.showNavigationButtons === false) return null;
  return pageNavStyleOf(config) === 'sides' ? { paddingHorizontal: SIDE_NAV_INSET } : null;
}

const SIZES = {
  sm: { h: 34, font: 13, icon: 9, small: 30 },
  md: { h: 40, font: 14, icon: 10, small: 34 },
  lg: { h: 46, font: 15, icon: 11, small: 38 },
};

function Chevron({ dir, color, size }: { dir: 'left' | 'right'; color: string; size: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderColor: color,
        borderTopWidth: 2.2,
        borderRightWidth: 2.2,
        borderRadius: 1,
        transform: [{ rotate: dir === 'right' ? '45deg' : '-135deg' }],
        marginLeft: dir === 'right' ? -size * 0.3 : size * 0.3,
      }}
    />
  );
}

function Check({ color, size }: { color: string; size: number }) {
  return (
    <View
      style={{
        width: size * 0.6,
        height: size * 1.15,
        borderColor: color,
        borderBottomWidth: 2.2,
        borderRightWidth: 2.2,
        borderRadius: 1,
        transform: [{ rotate: '45deg' }],
        marginTop: -size * 0.35,
      }}
    />
  );
}

function Arrow({ color, size }: { color: string; size: number }) {
  return (
    <View style={{ width: size + 6, height: size, justifyContent: 'center' }}>
      <View style={{ position: 'absolute', left: 0, right: 2, height: 2.2, borderRadius: 1, backgroundColor: color }} />
      <View style={{ position: 'absolute', right: 1 }}>
        <Chevron dir="right" color={color} size={size * 0.7} />
      </View>
    </View>
  );
}

export interface IamPageNavProps {
  part: 'top' | 'bottom' | 'overlay';
  config: InAppMessageConfig;
  pageIndex: number;
  messageId: string;
  onNavigatePage?: (messageId: string, pageIndex: number) => void;
  onDismiss: (messageId: string) => void;
  /** Extra bottom padding, such as the safe area on a full-screen message. */
  bottomPad?: number;
}

export function IamPageNav({ part, config, pageIndex, messageId, onNavigatePage, onDismiss, bottomPad = 0 }: IamPageNavProps) {
  const style = pageNavStyleOf(config);
  const count = config.pages?.length || 0;
  if (!style || style === 'hidden' || count <= 1 || config.showNavigationButtons === false) return null;

  const pn: any = (config as any).pageNavigation || {};
  const c = { ...DEFAULT_PAGE_NAV_COLORS, ...(pn.colors || {}) };
  const sz = (SIZES as any)[pn.size] || SIZES.md;
  const shape = pn.shape || 'pill';
  const radius = shape === 'square' ? 4 : shape === 'rounded' ? 10 : 999;
  const roundRadius = (dim: number) => (shape === 'square' ? 4 : shape === 'rounded' ? 10 : dim / 2);
  const first = pageIndex <= 0;
  const last = pageIndex >= count - 1;
  const hideFirst = (pn.firstPage || 'hide') === 'hide';
  const doneOnLast = (pn.lastPage || 'done') === 'done';
  const backLabel = String(pn.backLabel || '').trim() || 'Back';
  const nextLabel = String(pn.nextLabel || '').trim() || 'Next';
  const doneLabel = String(pn.doneLabel || '').trim() || 'Done';
  const space = Math.max(0, Math.min(64, Number(pn.spaceAbove ?? 12) || 0));
  const showBack = !(first && hideFirst);
  const showNext = !(last && !doneOnLast);
  const forwardLabel = last ? doneLabel : nextLabel;

  const goPrev = () => { if (!first) onNavigatePage?.(messageId, pageIndex - 1); };
  const goForward = () => {
    if (last) onDismiss(messageId);
    else onNavigatePage?.(messageId, pageIndex + 1);
  };
  const goTo = (i: number) => { if (i !== pageIndex) onNavigatePage?.(messageId, i); };

  const dim = (disabled: boolean) => (disabled ? { opacity: 0.35 } : null);

  const roundBtn = (kind: 'back' | 'next', size: number, r: number) => {
    const primary = kind === 'next';
    const disabled = kind === 'back' && first;
    return (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={primary ? forwardLabel : backLabel}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={primary ? goForward : goPrev}
        style={[
          { width: size, height: size, borderRadius: r, alignItems: 'center', justifyContent: 'center' },
          primary ? { backgroundColor: c.fill } : { borderWidth: 1.5, borderColor: c.outline },
          dim(disabled),
        ]}
      >
        {primary ? (last ? <Check color={c.text} size={sz.icon} /> : <Chevron dir="right" color={c.text} size={sz.icon} />) : <Chevron dir="left" color={c.ink} size={sz.icon} />}
      </TouchableOpacity>
    );
  };

  const dots = (clickable: boolean) => (
    <View style={s.dots}>
      {Array.from({ length: count }, (_, i) => {
        const active = i === pageIndex;
        const dot = <View style={{ height: 6, width: active ? 20 : 6, borderRadius: 3, backgroundColor: active ? c.fill : c.dot }} />;
        return clickable ? (
          <TouchableOpacity
            key={i}
            accessibilityRole="button"
            accessibilityLabel={`Page ${i + 1} of ${count}`}
            accessibilityState={{ selected: active }}
            hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
            onPress={() => goTo(i)}
          >
            {dot}
          </TouchableOpacity>
        ) : (
          <View key={i}>{dot}</View>
        );
      })}
    </View>
  );

  if (part === 'top') {
    if (style !== 'progress') return null;
    return (
      <View style={[s.top, shouldShowIamCloseButton(config) ? { paddingRight: 52 } : null]}>
        {showBack && (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={backLabel} disabled={first} onPress={goPrev} style={[s.topBack, dim(first)]} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Chevron dir="left" color={c.ink} size={sz.icon} />
          </TouchableOpacity>
        )}
        <View style={[s.track, { backgroundColor: c.dot }]} accessibilityRole="progressbar" accessibilityValue={{ min: 1, max: count, now: pageIndex + 1 }}>
          <View style={{ width: `${Math.round(((pageIndex + 1) / count) * 100)}%`, height: '100%', borderRadius: 999, backgroundColor: c.fill }} />
        </View>
        <Text style={[s.count, { color: c.ink }]}>{`${pageIndex + 1}/${count}`}</Text>
      </View>
    );
  }

  if (part === 'overlay') {
    if (style !== 'sides') return null;
    const side = (kind: 'back' | 'next') => {
      const primary = kind === 'next';
      const disabled = kind === 'back' && first;
      return (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={primary ? forwardLabel : backLabel}
          disabled={disabled}
          onPress={primary ? goForward : goPrev}
          style={[
            s.side,
            primary ? { right: 10, backgroundColor: c.fill } : { left: 10, backgroundColor: '#ffffff' },
            { borderRadius: roundRadius(36) },
            dim(disabled),
          ]}
        >
          {primary ? (last ? <Check color={c.text} size={sz.icon} /> : <Chevron dir="right" color={c.text} size={sz.icon} />) : <Chevron dir="left" color={c.ink} size={sz.icon} />}
        </TouchableOpacity>
      );
    };
    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        {showBack && side('back')}
        {showNext && side('next')}
      </View>
    );
  }

  // bottom
  const row: ViewStyle = { paddingTop: space, paddingBottom: 16 + bottomPad };
  const label = (text: string, color: string, weight: '500' | '600') => (
    <Text numberOfLines={1} style={{ color, fontSize: sz.font, fontWeight: weight }}>{text}</Text>
  );

  switch (style) {
    case 'buttons':
      return (
        <View style={[s.row, row]}>
          {showBack && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={backLabel} disabled={first} onPress={goPrev}
              style={[s.grow, { height: sz.h, borderRadius: radius, borderWidth: 1.5, borderColor: c.outline }, dim(first)]}>
              {label(backLabel, c.ink, '600')}
            </TouchableOpacity>
          )}
          {showNext && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={forwardLabel} onPress={goForward}
              style={[s.grow, { height: sz.h, borderRadius: radius, backgroundColor: c.fill, flexDirection: 'row', gap: 8 }]}>
              {label(forwardLabel, c.text, '600')}
              {!last && <Arrow color={c.text} size={sz.icon} />}
            </TouchableOpacity>
          )}
        </View>
      );
    case 'arrows_dots':
      return (
        <View style={[s.row, row, { justifyContent: 'space-between' }]}>
          {showBack ? roundBtn('back', sz.h, roundRadius(sz.h)) : <View style={{ width: sz.h, height: sz.h }} />}
          {dots(true)}
          {showNext ? roundBtn('next', sz.h, roundRadius(sz.h)) : <View style={{ width: sz.h, height: sz.h }} />}
        </View>
      );
    case 'dots':
      return <View style={[s.row, row, { justifyContent: 'center' }]}>{dots(true)}</View>;
    case 'progress':
      return showNext ? (
        <View style={[s.row, row]}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={forwardLabel} onPress={goForward}
            style={[s.grow, { height: sz.h, borderRadius: radius, backgroundColor: c.fill }]}>
            {label(forwardLabel, c.text, '600')}
          </TouchableOpacity>
        </View>
      ) : null;
    case 'steps': {
      const r = shape === 'pill' ? sz.small / 2 : shape === 'rounded' ? 9 : 4;
      return (
        <View style={[s.row, row, { justifyContent: 'space-between' }]}>
          <Text style={{ color: c.ink, fontSize: sz.font - 1, fontWeight: '500' }}>{`Step ${pageIndex + 1} of ${count}`}</Text>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {showBack && roundBtn('back', sz.small, r)}
            {showNext && roundBtn('next', sz.small, r)}
          </View>
        </View>
      );
    }
    case 'sides':
      return <View style={[s.row, row, { justifyContent: 'center' }]}>{dots(false)}</View>;
    case 'links':
      return (
        <View style={[s.row, row, { justifyContent: 'space-between' }]}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={backLabel} disabled={first || !showBack} onPress={goPrev}
            style={[{ paddingVertical: 6, opacity: showBack ? (first ? 0.35 : 1) : 0 }]}>
            {label(`← ${backLabel}`, c.ink, '500')}
          </TouchableOpacity>
          {showNext && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={forwardLabel} onPress={goForward} style={{ paddingVertical: 6 }}>
              <Text style={{ color: c.fill, fontSize: sz.font, fontWeight: '600', textDecorationLine: 'underline' }}>{last ? forwardLabel : `${forwardLabel} →`}</Text>
            </TouchableOpacity>
          )}
        </View>
      );
    default:
      return null;
  }
}

const s = StyleSheet.create({
  row: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16 },
  grow: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  top: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 14, paddingHorizontal: 16 },
  topBack: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  track: { flex: 1, height: 4, borderRadius: 999, overflow: 'hidden' },
  count: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  side: {
    position: 'absolute',
    top: '50%',
    marginTop: -18,
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 7,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
});
