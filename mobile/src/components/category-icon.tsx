import type { AndroidSymbol, SFSymbol } from 'expo-symbols';

import { Icon } from '@/components/ui/icon';

type Symbols = { sf: SFSymbol; md: AndroidSymbol };

// The web's lucide choices (src/components/shared/CategoryIcon.tsx) in each platform's own icon set.
const EXPENSE_ICONS: Record<string, Symbols> = {
  FOOD: { sf: 'fork.knife', md: 'restaurant' },
  TRANSPORT: { sf: 'bus', md: 'directions_bus' },
  GROCERIES: { sf: 'basket', md: 'shopping_basket' },
  ENTERTAINMENT: { sf: 'film', md: 'movie' },
  TRAVEL: { sf: 'airplane', md: 'flight' },
  RENT: { sf: 'house', md: 'house' },
  SHOPPING: { sf: 'bag', md: 'shopping_bag' },
  BILLS: { sf: 'doc.text', md: 'receipt' },
  HEALTH: { sf: 'heart.text.square', md: 'monitor_heart' },
};

const INCOME_ICONS: Record<string, Symbols> = {
  SALARY: { sf: 'banknote', md: 'payments' },
  FREELANCE: { sf: 'laptopcomputer', md: 'laptop' },
  BUSINESS: { sf: 'briefcase', md: 'work' },
  CASHBACK: { sf: 'percent', md: 'percent' },
  REWARDS: { sf: 'gift', md: 'redeem' },
  INTEREST: { sf: 'building.columns', md: 'savings' },
  REFUND: { sf: 'arrow.uturn.backward', md: 'undo' },
  GIFT: { sf: 'gift', md: 'card_giftcard' },
};

const FALLBACK: Symbols = { sf: 'wallet.bifold', md: 'account_balance_wallet' };

type Props = {
  category: string | null | undefined;
  type?: 'EXPENSE' | 'INCOME';
  size?: number;
  color?: string;
};

export function CategoryIcon({ category, type = 'EXPENSE', size = 18, color }: Props) {
  const key = category?.toUpperCase() ?? '';
  const symbols = (type === 'INCOME' ? INCOME_ICONS[key] : EXPENSE_ICONS[key]) ?? FALLBACK;
  return <Icon sf={symbols.sf} md={symbols.md} size={size} color={color} />;
}
