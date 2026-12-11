import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, type TextStyle } from "react-native";

/**
 * Nombre qui glisse en douceur vers sa nouvelle valeur (cote totale du
 * betslip, etc.) — évite le « flip » binaire d'une cote qui saute.
 */
export function AnimatedNumber({
  value,
  format,
  style,
}: {
  value: number;
  format?: (n: number) => string;
  style?: TextStyle | TextStyle[];
}) {
  const formatRef = useRef<(n: number) => string>(
    format ?? ((n: number) => n.toFixed(0)),
  );
  formatRef.current = format ?? formatRef.current;

  const anim = useRef(new Animated.Value(value)).current;
  const [display, setDisplay] = useState(() =>
    formatRef.current(value),
  );
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      anim.setValue(value);
      setDisplay(formatRef.current(value));
      return;
    }
    Animated.timing(anim, {
      toValue: value,
      duration: 320,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
    const id = anim.addListener(({ value: v }) => {
      setDisplay(formatRef.current(v));
    });
    return () => {
      anim.removeListener(id);
    };
  }, [value, anim]);

  return <Animated.Text style={style}>{display}</Animated.Text>;
}
