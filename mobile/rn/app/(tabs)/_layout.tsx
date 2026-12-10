import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { useEffect } from 'react';
import { fetchNotifications, isSuperseded, readPrivate } from '../../src/api';
import { useAuth } from '../../src/auth';
import { setUnread, useUnread } from '../../src/unread-store';
import { colors, fonts } from '../../src/theme';

// Five tabs, one real screen behind them (الرئيسية). The rest are placeholders on purpose.
export default function TabsLayout() {
  const { ready, user, unverified, stale } = useAuth();
  const unread = useUnread();

  // One read per launch (and per account), so the badge is there before the person opens anything. Nothing here
  // polls: a notification that arrives while the app is open shows the next time it starts or the feed is opened.
  useEffect(() => {
    if (!ready || !user || unverified || stale) {
      if (!user) setUnread(0);
      return;
    }
    let alive = true;
    readPrivate(fetchNotifications)
      .then((f) => { if (alive) setUnread(f.unread); })
      .catch((e) => { if (alive && !isSuperseded(e)) setUnread(0); });
    return () => { alive = false; };
  }, [ready, user, unverified, stale]);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.gold,
        tabBarInactiveTintColor: '#93A6BE',
        tabBarStyle: {
          backgroundColor: colors.navy,
          borderTopWidth: 0,
          height: 68,
          paddingTop: 7,
          paddingBottom: 10,
        },
        tabBarLabelStyle: { fontFamily: fonts.medium, fontSize: 10.5, lineHeight: 16 },
        sceneStyle: { backgroundColor: colors.cream },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'الرئيسية',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'home' : 'home-outline'} size={22} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="browse"
        options={{
          title: 'تصفح',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'grid' : 'grid-outline'} size={21} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="sell"
        options={{
          title: 'بيع',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'add-circle' : 'add-circle-outline'} size={24} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="messages"
        options={{
          title: 'الرسايل',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'chatbubbles' : 'chatbubbles-outline'} size={21} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="account"
        options={{
          title: 'حسابي',
          tabBarBadge: unread > 0 ? (unread > 99 ? '99+' : unread) : undefined,
          tabBarBadgeStyle: { backgroundColor: colors.gold, color: colors.navy, fontFamily: fonts.bold, fontSize: 10 },
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? 'person' : 'person-outline'} size={21} color={String(color)} />
          ),
        }}
      />
    </Tabs>
  );
}
