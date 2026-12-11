import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  fetchNotificationPrefs,
  fetchNotifications,
  isSuperseded,
  markNotificationsRead,
  readPrivate,
  updateNotificationPrefs,
  type AppNotification,
  type NotificationFeed,
  type NotificationPrefs,
} from '../src/api';
import { useAuth } from '../src/auth';
import SessionRetry from '../components/SessionRetry';
import {
  EMPTY_TEXT,
  LOAD_ERROR,
  NOTIFICATIONS_TITLE,
  NOTIFICATION_FILTERS,
  OPEN_LABEL,
  PREFS_ALWAYS_ON,
  PREFS_HINT,
  PREFS_LABEL,
  PREF_GROUPS,
  SIGNED_OUT_TEXT,
  appRouteForLink,
  filterNotifications,
  notificationIcon,
  notificationsState,
  prefsError,
  timeAgoAr,
  type NotificationFilter,
} from '../src/notifications-view';
import { setUnread } from '../src/unread-store';
import { colors, fonts, radius, shadow, space } from '../src/theme';

// «الإشعارات»: the app's copy of the site's notifications page. What a row means, which chip shows it and what
// each preference group says live in notifications-view.ts; this file paints them and owns the session rules.
export default function NotificationsScreen() {
  const router = useRouter();
  const { ready, user, unverified, stale } = useAuth();

  const [feed, setFeed] = useState<NotificationFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [prefsBusy, setPrefsBusy] = useState<keyof NotificationPrefs | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = (text: string) => {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 4000);
  };

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await readPrivate(fetchNotifications);
      setFeed(data);
      setUnread(data.unread);
      // The feed is on screen first; only then is it marked read, so a failed read never clears the badge for
      // notifications the person has not seen. A failure here leaves the rows as they came and says nothing:
      // the notification itself is not lost, and the next open tries again.
      if (data.unread > 0) {
        try {
          await readPrivate(() => markNotificationsRead());
          setUnread(0);
        } catch (e) {
          if (!isSuperseded(e)) { /* the badge stays: nothing was marked */ }
        }
      }
    } catch (e) {
      if (isSuperseded(e)) return;
      setError(LOAD_ERROR);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (ready && user && !unverified && !stale) void load();
  }, [ready, user, unverified, stale, load]);

  // the four groups are read once, on the same verified session as the feed
  useEffect(() => {
    if (!ready || !user || unverified || stale) return;
    let alive = true;
    readPrivate(fetchNotificationPrefs)
      .then((r) => { if (alive) setPrefs(r.prefs); })
      .catch(() => { if (alive) setPrefs(null); });
    return () => { alive = false; };
  }, [ready, user, unverified, stale]);

  // optimistic, like the site: flip on screen, put it back if the server refuses
  const togglePref = async (key: keyof NotificationPrefs) => {
    if (!prefs || prefsBusy) return;
    const next = !prefs[key];
    const before = prefs;
    setPrefs({ ...prefs, [key]: next });
    setPrefsBusy(key);
    try {
      const r = await readPrivate(() => updateNotificationPrefs({ [key]: next }));
      setPrefs(r?.prefs ?? { ...before, [key]: next });
    } catch (e) {
      if (isSuperseded(e)) return;
      setPrefs(before);
      say(prefsError());
    } finally {
      setPrefsBusy(null);
    }
  };

  const state = notificationsState({
    ready,
    fetching: loading,
    hasUser: !!user,
    unverified,
    stale,
    error,
    count: feed?.notifications.length ?? 0,
  });

  const all = feed?.notifications ?? [];
  const shown: AppNotification[] = filterNotifications(all, filter);

  const row = (n: AppNotification) => {
    const route = appRouteForLink(n.link);
    return (
      <View key={n.id} style={[styles.card, !n.read_at && styles.cardUnread]} testID={`notif-${n.id}`}>
        <Ionicons name={notificationIcon(n.kind) as never} size={20} color={colors.navy} style={styles.icon} />
        <View style={styles.cardBody}>
          <Text style={styles.cardTitle}>{n.title}</Text>
          {n.body ? <Text style={styles.cardText}>{n.body}</Text> : null}
          <Text style={styles.cardTime}>{timeAgoAr(n.created_at)}</Text>
        </View>
        {route ? (
          <Pressable
            onPress={() => router.push(route as never)}
            accessibilityRole="button"
            accessibilityLabel={`${OPEN_LABEL} — ${n.title}`}
            testID={`notif-${n.id}-open`}
            style={({ pressed }) => [styles.openBtn, pressed ? styles.pressed : null]}
          >
            <Text style={styles.openText}>{OPEN_LABEL}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  const body = () => {
    if (state === 'loading') {
      return <View style={styles.center}><ActivityIndicator color={colors.navy} /></View>;
    }
    if (state === 'unverified') {
      return <SessionRetry testID="notifications-unverified" />;
    }
    if (state === 'signed-out') {
      return (
        <View style={styles.center} testID="notifications-signed-out">
          <Text style={styles.centerText}>{SIGNED_OUT_TEXT}</Text>
          <Pressable onPress={() => router.push('/login')} accessibilityRole="button" testID="notifications-login" style={styles.primary}>
            <Text style={styles.primaryText}>تسجيل الدخول</Text>
          </Pressable>
        </View>
      );
    }
    if (state === 'error') {
      return (
        <View style={styles.center} testID="notifications-error">
          <Text style={styles.centerText}>{error}</Text>
          <Pressable onPress={() => void load()} accessibilityRole="button" testID="notifications-retry" style={styles.primary}>
            <Text style={styles.primaryText}>جرّب تاني</Text>
          </Pressable>
        </View>
      );
    }
    if (state === 'empty') {
      return (
        <View style={styles.center} testID="notifications-empty">
          <Ionicons name="notifications-outline" size={34} color={colors.muted} />
          <Text style={styles.centerText}>{EMPTY_TEXT}</Text>
        </View>
      );
    }
    return (
      <ScrollView contentContainerStyle={styles.scroll} testID="notifications-list">
        <View style={styles.chips}>
          {NOTIFICATION_FILTERS.map((f) => (
            <Pressable
              key={f.key}
              onPress={() => setFilter(f.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: filter === f.key }}
              testID={`notif-filter-${f.key}`}
              style={[styles.chip, filter === f.key && styles.chipOn]}
            >
              <Text style={[styles.chipText, filter === f.key && styles.chipTextOn]}>{f.label}</Text>
            </Pressable>
          ))}
        </View>
        {shown.length === 0 ? (
          <Text style={styles.centerText} testID="notifications-filter-empty">{EMPTY_TEXT}</Text>
        ) : shown.map(row)}
      </ScrollView>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="رجوع" testID="notifications-back" style={styles.back}>
          <Ionicons name="chevron-back" size={22} color={colors.cream} />
        </Pressable>
        <Text style={styles.headerText}>{NOTIFICATIONS_TITLE}</Text>
        <Pressable
          onPress={() => setPrefsOpen((o) => !o)}
          accessibilityRole="button"
          accessibilityLabel={PREFS_LABEL}
          accessibilityState={{ expanded: prefsOpen }}
          testID="notif-prefs-toggle"
          style={styles.gear}
        >
          <Ionicons name="settings-outline" size={19} color={colors.cream} />
        </Pressable>
      </View>

      {notice ? <Text style={styles.notice} testID="notifications-notice">{notice}</Text> : null}

      {prefsOpen ? (
        <View style={styles.prefs} testID="notif-prefs-panel">
          <Text style={styles.prefsHint}>{PREFS_HINT}</Text>
          {PREF_GROUPS.map((g) => {
            const on = prefs ? prefs[g.key] : true;
            return (
              <Pressable
                key={g.key}
                onPress={() => void togglePref(g.key)}
                disabled={!prefs || !!prefsBusy}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on, disabled: !prefs || !!prefsBusy }}
                // React Native Web only renders aria-checked from this prop, and a checkbox without it is a
                // checkbox a screen reader cannot report
                aria-checked={on}
                testID={`pref-${g.key}`}
                style={({ pressed }) => [styles.prefRow, pressed ? styles.pressed : null, !prefs ? styles.prefRowOff : null]}
              >
                <Ionicons name={on ? 'checkbox' : 'square-outline'} size={20} color={on ? colors.navy : colors.muted} />
                <View style={styles.prefText}>
                  <Text style={styles.prefLabel}>{g.label}</Text>
                  <Text style={styles.prefHintLine}>{g.hint}</Text>
                </View>
                {prefsBusy === g.key ? <ActivityIndicator size="small" color={colors.muted} /> : null}
              </Pressable>
            );
          })}
          <View style={styles.alwaysOnRow}>
            <Ionicons name="lock-closed-outline" size={13} color={colors.muted} />
            <Text style={styles.alwaysOn}>{PREFS_ALWAYS_ON}</Text>
          </View>
        </View>
      ) : null}

      {body()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.cream },
  header: {
    backgroundColor: colors.navy,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space(3),
    paddingVertical: space(3),
    gap: space(2),
  },
  back: { padding: space(1) },
  headerText: { flex: 1, fontFamily: fonts.bold, fontSize: 16, color: colors.cream, textAlign: 'center' },
  gear: { padding: space(1) },
  notice: {
    fontFamily: fonts.medium,
    fontSize: 12,
    color: colors.navy,
    backgroundColor: colors.goldSoft,
    paddingVertical: space(2),
    paddingHorizontal: space(4),
    textAlign: 'center',
  },
  scroll: { padding: space(4), gap: space(2) },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: space(2), marginBottom: space(1) },
  chip: {
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    borderRadius: radius.pill,
    paddingVertical: space(2),
    paddingHorizontal: space(3),
  },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontFamily: fonts.medium, fontSize: 12, color: colors.navy },
  chipTextOn: { color: colors.cream },
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space(2),
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: space(3),
    ...shadow,
  },
  cardUnread: { backgroundColor: colors.goldSoft },
  icon: { marginTop: 2 },
  cardBody: { flex: 1, gap: 2 },
  cardTitle: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.ink, textAlign: 'right' },
  cardText: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 20, color: colors.muted, textAlign: 'right' },
  cardTime: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, textAlign: 'right' },
  openBtn: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.sm,
    paddingVertical: space(1.5),
    paddingHorizontal: space(2.5),
    alignSelf: 'center',
  },
  openText: { fontFamily: fonts.medium, fontSize: 12, color: colors.navy },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space(6), gap: space(3) },
  centerText: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 22, color: colors.muted, textAlign: 'center' },
  emptyIcon: { fontSize: 34 },
  primary: {
    backgroundColor: colors.navy,
    borderRadius: radius.md,
    paddingVertical: space(3),
    paddingHorizontal: space(6),
    minHeight: 46,
    justifyContent: 'center',
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 14, color: colors.cream },
  prefs: {
    backgroundColor: colors.card,
    margin: space(4),
    marginBottom: 0,
    borderRadius: radius.md,
    padding: space(3),
    gap: space(3),
    ...shadow,
  },
  prefsHint: { fontFamily: fonts.regular, fontSize: 11.5, lineHeight: 19, color: colors.muted, textAlign: 'right' },
  prefRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space(2) },
  prefRowOff: { opacity: 0.6 },
  prefText: { flex: 1, gap: 2 },
  prefLabel: { fontFamily: fonts.bold, fontSize: 13, color: colors.ink, textAlign: 'right' },
  prefHintLine: { fontFamily: fonts.regular, fontSize: 11.5, lineHeight: 19, color: colors.muted, textAlign: 'right' },
  alwaysOnRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  alwaysOn: { flex: 1, fontFamily: fonts.regular, fontSize: 11.5, lineHeight: 19, color: colors.muted, textAlign: 'right' },
  pressed: { opacity: 0.75 },
});
