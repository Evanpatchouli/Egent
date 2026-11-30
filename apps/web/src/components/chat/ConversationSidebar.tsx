import { Button, Menu } from '@material-tailwind/react';
import { useRef, useState, type ComponentProps } from 'react';
import type { ConversationInfo } from '@egent/shared';
/** Only conversation-bearing projects appear, including retained historical project paths. */
export function ConversationSidebar({
  conversations,
  activeId,
  onSelect,
  onCreate,
  onRefresh,
  onRemove,
  onRemoveProject,
  refreshing,
}: {
  conversations: ConversationInfo[];
  activeId?: string;
  onSelect: (conversation: ConversationInfo) => void;
  onCreate: (project?: ConversationInfo) => void;
  onRefresh: () => void;
  onRemove: (conversation: ConversationInfo) => void;
  onRemoveProject: (project: ConversationInfo) => void;
  refreshing: boolean;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const groups = new Map<string, ConversationInfo[]>();
  for (const item of conversations) {
    const key = (item.hostId ?? '') + ':' + item.projectPath;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return (
    <>
      <Button ripple className="new-chat" onClick={() => onCreate()}>
        <span aria-hidden>＋</span> 新聊天
      </Button>
      <div className="sidebar-project-heading">
        <h2 className="sidebar-label">项目</h2>
        <Button
          ripple
          variant="ghost"
          className="sidebar-refresh"
          aria-label="刷新会话"
          aria-busy={refreshing}
          title={refreshing ? '正在刷新会话…' : '刷新会话'}
          disabled={refreshing}
          onClick={onRefresh}
        >
          <svg
            className={refreshing ? 'is-refreshing' : ''}
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 6M4 12l2 6a7 7 0 0 0 12-1" />
          </svg>
        </Button>
      </div>
      {groups.size === 0 && <p className="sidebar-empty">还没有会话。选择项目，开始第一条聊天。</p>}
      <nav aria-label="会话历史">
        {[...groups].map(([path, rows]) => (
          <section className="project-group" key={path}>
            <HistoryMenu
              className="project-toggle"
              menuLabel={rows[0]!.projectName + '的操作'}
              onCreate={rows[0]!.hostId ? () => onCreate(rows[0]!) : undefined}
              onRemove={() => onRemoveProject(rows[0]!)}
              title={rows[0]!.projectPath}
              aria-expanded={!collapsed.has(path)}
              onClick={() =>
                setCollapsed((current) => {
                  const next = new Set(current);
                  if (next.has(path)) next.delete(path);
                  else next.add(path);
                  return next;
                })
              }
            >
              <span aria-hidden>{collapsed.has(path) ? '▸' : '▾'}</span>
              <span>{rows[0]!.projectName}</span>
              <small className="project-owner-label">{rows[0]!.hostName}</small>
            </HistoryMenu>
            {collapsed.has(path) && rows.some((item) => item.mentionAlert) && (
              <p className="collapsed-mention conversation-mention">
                {rows.find((item) => item.mentionAlert)?.mentionAlert?.senderName} @ 了你
              </p>
            )}
            {!collapsed.has(path) &&
              rows.map((item) => (
                <ConversationMenu
                  key={item.id}
                  item={item}
                  active={item.id === activeId}
                  onSelect={() => onSelect(item)}
                  onRemove={() => onRemove(item)}
                />
              ))}
          </section>
        ))}
      </nav>
    </>
  );
}

function ConversationMenu({
  item,
  active,
  onSelect,
  onRemove,
}: {
  item: ConversationInfo;
  active: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  return (
    <HistoryMenu
      className={'conversation-link ' + (active ? 'selected' : '')}
      aria-current={active ? 'page' : undefined}
      title={item.title}
      onClick={onSelect}
      menuLabel={item.title + '的操作'}
      onRemove={onRemove}
    >
      <span className="conversation-copy">
        <span className="conversation-title">{item.title}</span>
        {item.mentionAlert && (
          <span className="conversation-mention" title={`${item.mentionAlert.senderName} @ 了你`}>
            {item.mentionAlert.senderName} @ 了你
          </span>
        )}
      </span>
      {item.unreadCount > 0 && (
        <span className="unread" aria-label={item.unreadCount + ' 条未读'}>
          {item.unreadCount > 99 ? '99+' : item.unreadCount}
        </span>
      )}
    </HistoryMenu>
  );
}

function HistoryMenu({
  children,
  menuLabel,
  onCreate,
  onRemove,
  ...buttonProps
}: Pick<
  ComponentProps<'button'>,
  'children' | 'className' | 'title' | 'onClick' | 'aria-expanded' | 'aria-current'
> & {
  menuLabel: string;
  onCreate?: () => void;
  onRemove: () => void;
}) {
  const row = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  return (
    <>
      <Button
        ref={row}
        variant="ghost"
        ripple
        aria-haspopup="menu"
        aria-expanded={!!position}
        {...buttonProps}
        onContextMenu={(event) => {
          event.preventDefault();
          setPosition({ left: event.clientX, top: event.clientY });
        }}
        onKeyDown={(event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            const bounds = event.currentTarget.getBoundingClientRect();
            setPosition({ left: bounds.left, top: bounds.bottom });
          }
        }}
      >
        {children}
      </Button>
      {position && (
        <Menu open onOpenChange={() => setPosition(null)} placement="bottom-start" offset={0}>
          <Menu.Trigger
            as="span"
            aria-hidden="true"
            className="pointer-events-none fixed size-0"
            style={position}
          />
          <Menu.Content
            aria-label={menuLabel}
            returnFocus={false}
            onKeyDownCapture={(event) => {
              if (event.key === 'Escape') row.current?.focus();
            }}
            className="min-w-24 p-1"
          >
            {onCreate && (
              <Menu.Item ripple onClick={onCreate} className="flex items-center gap-2">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 4h16v12H9l-5 4V4Zm8 3v6m-3-3h6" />
                </svg>
                新建会话
              </Menu.Item>
            )}
            <Menu.Item ripple onClick={onRemove} className="flex items-center gap-2 text-red-700">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
              </svg>
              移除
            </Menu.Item>
          </Menu.Content>
        </Menu>
      )}
    </>
  );
}
