import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

export type Notice = {
  id: string;
  title: string;
  body: string;
  kind: string;
  isRead: boolean;
  createdAt: string;
  canteenId?: string | null;
};

/** Notifications for the signed-in user only. The server filters by the user's id. */
export function useNotifications(enabled: boolean, pollMs = 12000) {
  const [items, setItems] = useState<Notice[]>([]);

  const load = useCallback(() => {
    api('/notifications').then(setItems).catch(() => {});
  }, []);

  useEffect(() => {
    if (!enabled) return;
    load();
    const t = window.setInterval(load, pollMs);
    return () => window.clearInterval(t);
  }, [enabled, load, pollMs]);

  const unread = items.filter((n) => !n.isRead).length;

  const markRead = async (id: string) => {
    await api(`/notifications/${id}/read`, { body: {} }).catch(() => {});
    setItems((xs) => xs.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
  };

  const markAllRead = async () => {
    await api('/notifications/read-all', { body: {} }).catch(() => {});
    setItems((xs) => xs.map((n) => ({ ...n, isRead: true })));
  };

  return { items, unread, load, markRead, markAllRead };
}

/** Where a notification leads, based on its kind and the viewer's roles. */
export function targetFor(n: Notice, roles: string[]): string {
  const [head, orderId] = n.kind.split('|');
  const isCustomer = roles.some((r) => r === 'STUDENT' || r === 'TEACHER');
  if (head === 'ORDER' && orderId) return `/orders/${orderId}`;
  if (head === 'MENU') return isCustomer ? '/home' : '/counter?tab=menu';
  if (n.kind === 'LOW_STOCK' || n.kind === 'OUT_OF_STOCK') {
    return roles.includes('FOOD_COUNTER') ? '/counter?tab=stock' : '/admin?tab=inventory';
  }
  return isCustomer ? '/home' : '/';
}