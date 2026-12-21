'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { RefreshCw, Sun, Moon } from 'lucide-react';
import { formatClockTime } from '../../../lib/clock';
import { usePersistentTheme } from '../../../lib/usePersistentTheme';
import { isExecutivePosition, isLeaderPosition } from '../../../lib/roleUtils';
import AppSidebar from '../../../components/AppSidebar';
import MobileBottomNav from '../../../components/MobileBottomNav';
import { getMainSidebarItems, sidebarActionIcons } from '../../../lib/sidebarConfig';

const HREF_TO_MOBILE_TAB = {
  '/admin/field-attendance': 'FIELD_ATTENDANCE',
  '/admin/employees': 'EMPLOYEE_ADMIN',
  '/admin/taxi-audit': 'TAXI_AUDIT',
  '/admin/terminal-attendance': 'TERMINAL_ATTENDANCE',
  '/admin/naver-calendars': 'NAVER_CALENDARS',
  '/team/taxi-audit': 'TEAM_TAXI_AUDIT',
  '/team/taxi-report': 'TEAM_TAXI_REPORT',
};

export default function EmployeeAdminShell({ title, subtitle, children, activeHref, activeTab, onRefresh }) {
  const currentActiveHref = activeHref || activeTab || '/admin/employees';
  const router = useRouter();
  const [time, setTime] = useState('');
  const [userProfile, setUserProfile] = useState(() => {
    if (typeof window === 'undefined') {
      return { name: '', rank: '', loginId: '', empNo: '', team: '', position: '' };
    }
    return {
      name: localStorage.getItem('user-name') || '',
      rank: localStorage.getItem('user-rank') || '',
      loginId: localStorage.getItem('user-login-id') || '',
      empNo: localStorage.getItem('user-emp-no') || '',
      team: localStorage.getItem('user-team') || '',
      position: localStorage.getItem('user-position') || '',
    };
  });
  const [theme, setTheme] = usePersistentTheme('dark');
  const [mounted, setMounted] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isLeader, setIsLeader] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      setMounted(true);
      if (typeof window !== 'undefined') {
        setIsAdmin(localStorage.getItem('user-is-admin') === 'true');
        const pos = localStorage.getItem('user-position') || '';
        setIsLeader(isLeaderPosition(pos) || isExecutivePosition(pos));
      }
    });
    const tick = () => {
      setTime(formatClockTime(new Date()));
    };
    Promise.resolve().then(() => {
      if (active) tick();
    });
    const timer = setInterval(tick, 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!mounted) return;
    const syncProfile = async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        const json = await res.json();
        if (json?.success && json.user) {
          const nextPosition = json.user.position || '';
          const nextIsAdmin = !!json.user.isAdmin;
          const nextIsLeader = !!json.user.isLeader || isLeaderPosition(nextPosition) || isExecutivePosition(nextPosition);
          const nextProfile = {
            name: json.user.name || '',
            rank: json.user.rank || '',
            loginId: json.user.loginId || '',
            empNo: json.user.empNo || '',
            team: json.user.team || json.user.dept || '',
            position: nextPosition,
          };
          setUserProfile(nextProfile);
          setIsAdmin(nextIsAdmin);
          setIsLeader(nextIsLeader);
          localStorage.setItem('user-is-admin', String(nextIsAdmin));
          localStorage.setItem('user-position', nextPosition);
          localStorage.setItem('user-name', nextProfile.name);
          localStorage.setItem('user-rank', nextProfile.rank);
          localStorage.setItem('user-login-id', nextProfile.loginId);
          localStorage.setItem('user-emp-no', nextProfile.empNo);
          localStorage.setItem('user-team', nextProfile.team);
        }
      } catch {
        // keep cached profile
      }
    };
    syncProfile();
  }, [mounted]);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
  };

  const handleLogout = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    localStorage.removeItem('user-is-admin');
    localStorage.removeItem('user-position');
    localStorage.removeItem('user-emp-no');
    localStorage.removeItem('user-name');
    localStorage.removeItem('user-rank');
    localStorage.removeItem('user-login-id');
    localStorage.removeItem('user-team');
    router.push('/login');
  }, [router]);

  const sidebarItems = getMainSidebarItems({
    isAdmin,
    isLeader,
    dept: userProfile.team,
    position: userProfile.position,
  }).map(item => {
    const tabMatch = item.href.match(/\?tab=([A-Z_]+)/);
    const itemTab = tabMatch ? tabMatch[1] : null;
    return {
      ...item,
      active: item.href === currentActiveHref || item.activeHref === currentActiveHref,
      onClick: () => {
        router.push(item.href);
      },
      href: itemTab ? undefined : item.href
    };
  });

  const footerActions = [
    {
      label: '로그아웃',
      icon: sidebarActionIcons.logout,
      onClick: handleLogout,
      color: 'var(--red)'
    },
    {
      label: '마이페이지',
      icon: sidebarActionIcons.mypage,
      href: '/mypage',
      color: 'var(--blue)'
    }
  ];

  const profileBadges = [
    ...(isAdmin ? [{ label: 'ADMIN', background: 'var(--red)', color: '#fff' }] : []),
    ...(isLeader ? [{ label: 'LEADER', background: 'var(--amber)', color: '#111' }] : []),
  ];

  const mobileActiveTab = HREF_TO_MOBILE_TAB[currentActiveHref] || activeTab || '';

  return (
    <div className="ga-theme">
      <AppSidebar
        brandLabel="HECTO 근태관리"
        items={sidebarItems}
        profile={mounted ? {
          name: userProfile.name || (isAdmin ? '관리자' : '직원'),
          rank: userProfile.rank,
          loginId: userProfile.loginId,
          empNo: userProfile.empNo,
          team: userProfile.team
        } : {
          name: '',
          rank: '',
          loginId: '',
          empNo: '',
          team: ''
        }}
        profileBadges={profileBadges}
        footerActions={footerActions}
        version="v2.1.0"
      />

      <div className="mobile-header">
        <Image
          src="/HQ.png"
          alt="HECTO"
          width={120}
          height={32}
          className="mobile-header__logo"
          priority
          style={{ objectFit: 'contain' }}
        />
        <div className="mobile-header__actions">
          <button
            className="icon-btn"
            onClick={() => (typeof onRefresh === 'function' ? onRefresh() : router.refresh())}
            title="새로고침"
          >
            <RefreshCw style={{ width: 15, height: 15 }} />
          </button>
          <button className="icon-btn" onClick={toggleTheme} title={theme === 'dark' ? '라이트 모드' : '다크 모드'}>
            {theme === 'dark' ? <Sun style={{ width: 15, height: 15 }} /> : <Moon style={{ width: 15, height: 15 }} />}
          </button>
        </div>
      </div>

      <main className="main-content">
        <div className="top-bar has-mobile-actions">
          <div>
            <h1 style={{ fontSize: 20, fontWeight: 800, color: 'var(--text-1)' }}>{title}</h1>
            {subtitle ? <p style={{ fontSize: 13, color: 'var(--text-2)', fontWeight: 500, marginTop: 2 }}>{subtitle}</p> : null}
          </div>
          <div className="top-actions">
            <button
              className="icon-btn"
              onClick={() => (typeof onRefresh === 'function' ? onRefresh() : router.refresh())}
              title="새로고침"
            >
              <RefreshCw style={{ width: 15, height: 15 }} />
            </button>
            <button className="icon-btn" onClick={toggleTheme} title={theme === 'dark' ? '라이트 모드' : '다크 모드'}>
              {theme === 'dark' ? <Sun style={{ width: 15, height: 15 }} /> : <Moon style={{ width: 15, height: 15 }} />}
            </button>
            <div className="time-display">{time}</div>
          </div>
        </div>

        {children}
      </main>

      <MobileBottomNav
        activeTab={mobileActiveTab}
        onNavigate={(href) => { if (href) router.push(href); }}
        isAdmin={isAdmin}
        isLeader={isLeader}
        profile={mounted ? {
          empNo: userProfile.empNo,
          name: userProfile.name || (isAdmin ? '관리자' : '직원'),
          rank: userProfile.rank,
          team: userProfile.team,
          dept: userProfile.team,
          position: userProfile.position,
        } : {}}
        onLogout={handleLogout}
      />
    </div>
  );
}
