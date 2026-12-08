// Icon set: Lucide (ISC license), bundled locally by the build, no CDN.
// Text in the UI may still contain emoji (labels, category icons stored in the database);
// jsx-runtime-icons.js turns each emoji into the matching Lucide icon at render time, so every screen looks the same.
import React from 'react';
import {
  CircleCheck, Handshake, Star, Bell, MapPin, MessageCircle, Tag, ChartColumn, Target, RefreshCw, Clock, TriangleAlert, ShieldCheck,
  Flag, Heart, Ban, Pencil, Check, PartyPopper, Eye, Search, X, Banknote, Package, CircleX, Sparkles, Hammer, Circle, Camera, Scale,
  Lightbulb, Upload, ShoppingBag, Bot, TrendingUp, TrendingDown, Rocket, Save, ShoppingCart, Repeat, Hand, Smile, Frown, Zap, Turtle,
  Link, BookOpen, Lock, Calendar, Flame, Sun, Moon, Menu, FileText, KeyRound, User, Smartphone, Laptop, WashingMachine, Sofa, Car,
  House, Shirt, Baby, Volleyball, PawPrint, Wrench, Toolbox, Trash2, Plus, Info, Users, Settings, Inbox, Shield, ListChecks, Gift,
  CirclePlus, Image, LayoutDashboard, Megaphone, Home, Coins, FileSearch,
} from 'lucide-react';

export const ICONS = {
  check: CircleCheck, handshake: Handshake, star: Star, bell: Bell, pin: MapPin, chat: MessageCircle, tag: Tag, chart: ChartColumn, target: Target,
  refresh: RefreshCw, clock: Clock, warn: TriangleAlert, shield: ShieldCheck, flag: Flag, heart: Heart, ban: Ban, edit: Pencil, tick: Check, party: PartyPopper,
  eye: Eye, search: Search, x: X, money: Banknote, box: Package, cross: CircleX, sparkles: Sparkles, tools: Hammer, dot: Circle, camera: Camera, scale: Scale,
  idea: Lightbulb, upload: Upload, bag: ShoppingBag, bot: Bot, up: TrendingUp, down: TrendingDown, rocket: Rocket, save: Save, cart: ShoppingCart, repeat: Repeat,
  hand: Hand, smile: Smile, frown: Frown, zap: Zap, slow: Turtle, link: Link, book: BookOpen, lock: Lock, calendar: Calendar, fire: Flame, sun: Sun, moon: Moon,
  menu: Menu, doc: FileText, key: KeyRound, user: User, phone: Smartphone, laptop: Laptop, washer: WashingMachine, sofa: Sofa, car: Car, house: House,
  shirt: Shirt, baby: Baby, sport: Volleyball, paw: PawPrint, wrench: Wrench, toolbox: Toolbox, trash: Trash2, plus: Plus, info: Info, users: Users,
  settings: Settings, inbox: Inbox, shield2: Shield, list: ListChecks, gift: Gift, pluscircle: CirclePlus, image: Image, dashboard: LayoutDashboard,
  megaphone: Megaphone, home: Home, coins: Coins, filesearch: FileSearch,
};

// emoji character -> icon name (variation selectors are removed before lookup)
export const EMOJI = {
  '✅': 'check', '🤝': 'handshake', '⭐': 'star', '★': 'star', '☆': 'star-o', '🔔': 'bell', '📍': 'pin', '💬': 'chat', '🏷': 'tag', '📊': 'chart', '🎯': 'target',
  '🔄': 'refresh', '🔁': 'repeat', '🕐': 'clock', '⚠': 'warn', '🛡': 'shield', '🚩': 'flag', '❤': 'heart', '🤍': 'heart', '🚫': 'ban', '✏': 'edit', '✔': 'tick', '✓': 'tick',
  '🎉': 'party', '👁': 'eye', '👀': 'eye', '🔍': 'search', '🔎': 'search', '✕': 'x', '💰': 'money', '💵': 'money', '📦': 'box', '❌': 'cross', '✨': 'sparkles',
  '📉': 'down', '📈': 'up', '🛠': 'tools', '⚪': 'dot', '🟢': 'dot', '📷': 'camera', '📸': 'camera', '⚖': 'scale', '💡': 'idea', '📤': 'upload', '🛍': 'bag',
  '🤖': 'bot', '🚀': 'rocket', '💾': 'save', '🛒': 'cart', '👋': 'hand', '😉': 'smile', '😄': 'smile', '😕': 'frown', '⚡': 'zap', '🐢': 'slow', '🔗': 'link',
  '📘': 'book', '🔒': 'lock', '📅': 'calendar', '🔥': 'fire', '☀': 'sun', '🌙': 'moon', '☰': 'menu', '📄': 'doc', '🔑': 'key', '👤': 'user',
  '📱': 'phone', '💻': 'laptop', '🧺': 'washer', '🛋': 'sofa', '🚗': 'car', '🏠': 'house', '👕': 'shirt', '🧸': 'baby', '⚽': 'sport', '🐾': 'paw',
  '🧰': 'toolbox', '🔧': 'wrench', '🗑': 'trash', '➕': 'plus', 'ℹ': 'info',
};
export const EMOJI_RE = /(?:[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u2B50\u2B06\u2B05\u27A1\u2705\u274C\u2764\u2605\u2606\u2630\u2715\u2713\u2714]\uFE0F?\u200D?)+/gu;

export function Icon({ n, size = '1.1em', className = '', style, ...rest }) {
  const base = n === 'star-o' ? 'star' : n;
  const C = ICONS[base];
  if (!C) return null;
  return <C className={'lu ' + className} size={size} strokeWidth={2} aria-hidden="true" focusable="false"
    style={{ verticalAlign: '-0.18em', flex: 'none', ...(n === 'star' || n === 'heart' ? { fill: 'currentColor' } : null), ...style }} {...rest} />;
}
// category icons come from the database as emoji; this maps them (and a slug fallback) to Lucide
export function CatIcon({ emoji, size }) { const k = EMOJI[String(emoji || '').replace(/\uFE0F/g, '')]; return k ? <Icon n={k} size={size} /> : null; }
