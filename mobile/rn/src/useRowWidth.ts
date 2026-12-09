import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';

// Measures a container and keeps the value fresh on rotation/resize.
// On the web the number comes from the real DOM box of the element (looked up by testID), not from
// window.innerWidth and not from React Native Web's own measure(): a static export is first laid out
// on a server with no window, and RNW keeps that placeholder size after hydration. On a device
// onLayout is the native measurement and is already correct.
export function useRowWidth(testID: string) {
  const ref = useRef<ComponentRef<typeof View> | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const measure = () => {
      const el = document.querySelector(`[data-testid="${testID}"]`);
      const w = el ? el.getBoundingClientRect().width : 0;
      if (w > 0) setWidth(w);
    };
    measure();
    window.addEventListener('resize', measure);
    const t = setTimeout(measure, 250);
    return () => {
      window.removeEventListener('resize', measure);
      clearTimeout(t);
    };
  }, [testID]);

  const onLayout = (e: LayoutChangeEvent) => {
    if (Platform.OS === 'web') return;
    const w = e.nativeEvent.layout.width;
    if (w > 0) setWidth(w);
  };

  return { ref, width, onLayout };
}
