import { useNavigate } from 'react-router-dom';
import { AppShell } from '../components/Layouts';
import { Empty } from '../components/ui';
import { useAuth } from '../state';
import { targetFor, useNotifications, type Notice } from '../hooks/useNotifications';

function iconFor(kind: string) {
  if (kind.startsWith('MENU')) return '🍽️';
  if (kind.startsWith('ORDER')) return '🧾';
  if (kind.includes('STOCK')) return '⚠️';
  return '🔔';
}

export function NotificationsPage() {
  const { user } = useAuth();
  const nav = useNavigate();
  const { items, unread, markRead, markAllRead } = useNotifications(Boolean(user));
  const roles = user?.roles ?? [];

  const open = async (n: Notice) => {
    if (!n.isRead) await markRead(n.id);
    nav(targetFor(n, roles));
  };

  return (
    <AppShell title="Notifications">
      <div className="stack">
        <div className="row between">
          <span className="small muted">{unread} unread</span>
          {unread > 0 && (
            <button className="btn sm ghost" onClick={markAllRead}>Mark all as read</button>
          )}
        </div>

        {!items.length ? (
          <Empty>No notifications yet. Today's menu and your order updates will appear here.</Empty>
        ) : (
          <div className="stack">
            {items.map((n) => (
              <button
                key={n.id}
                type="button"
                className={`notice-item ${n.isRead ? '' : 'unread'}`}
                onClick={() => open(n)}
              >
                <span className="n-icon" aria-hidden>{iconFor(n.kind)}</span>
                <span className="grow">
                  <b>{n.title}</b>
                  {!n.isRead && <span className="badge bad" style={{ marginLeft: 8 }}>New</span>}
                  <div className="small">{n.body}</div>
                  <div className="n-time">
                    {new Date(n.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                  </div>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}