import { StyleSheet } from 'react-native';

import { formatCurrency, isSettled, roundCurrencyAmount } from '@/lib/currency';
import { Text, type TextProps, type TextTone } from '@/components/ui/text';

type Props = Omit<TextProps, 'tone' | 'children'> & {
  amount: number;
  // 'balance' colours by sign: > 0 is owed to you (emerald), < 0 is what you owe (rose),
  // settled is neutral. Never the accent colour (Q24).
  tone?: 'balance' | TextTone;
  // Prefix "+" or "−" from the sign; otherwise the absolute value is shown.
  signed?: boolean;
};

export function AmountText({ amount, tone = 'default', signed = false, variant = 'amount', ...rest }: Props) {
  const rounded = roundCurrencyAmount(amount);
  const settled = isSettled(rounded);
  const resolvedTone: TextTone =
    tone === 'balance' ? (settled ? 'secondary' : rounded > 0 ? 'positive' : 'negative') : tone;
  const sign = signed && !settled ? (rounded > 0 ? '+' : '−') : '';
  const text = `${sign}${formatCurrency(Math.abs(rounded))}`;

  return (
    <Text
      {...rest}
      style={[styles.tabular, rest.style]}
      variant={variant}
      tone={resolvedTone}
      // Screen readers read U+2212 inconsistently; give them a plain minus.
      accessibilityLabel={rest.accessibilityLabel ?? text.replace('−', '-')}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  tabular: { fontVariant: ['tabular-nums'] },
});
