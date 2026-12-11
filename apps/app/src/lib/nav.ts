import type { LinkProps } from '@tanstack/react-router'
import {
  Award,
  BookOpenCheck,
  Building2,
  CirclePlus,
  ClipboardCheck,
  FileText,
  Goal,
  LayoutDashboard,
  ListChecks,
  ListTodo,
  Rows3,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { Resource } from '@hub/shared/permissions'

/*
  The app's navigation: the pages shown in the sidebar, grouped.
  Add a page here once its route exists in src/routes/_app/.
  `to` is type-checked against the real routes.
*/

export type AppNavItem = {
  label: string
  to: NonNullable<LinkProps['to']>
  icon: LucideIcon
  /** A live count next to the label (only shown when above 0) */
  badge?: 'pending-entries'
  /** Only shown to roles with this permission (e.g. Members don't see reports at all) */
  permission?: { resource: Resource; action: string }
}

export type AppNavGroup = {
  label: string
  items: AppNavItem[]
}

export const appNav: AppNavGroup[] = [
  {
    label: 'Overview',
    items: [{ label: 'Dashboard', to: '/', icon: LayoutDashboard }],
  },
  {
    label: 'Emissions',
    items: [
      { label: 'Add emissions', to: '/emissions/new', icon: CirclePlus },
      { label: 'Entries', to: '/emissions', icon: Rows3, badge: 'pending-entries' },
    ],
  },
  {
    label: 'Reduction',
    // Everyone: Members read targets and initiatives; Admins and Managers set them; the people assigned update progress
    items: [
      { label: 'Targets', to: '/reduction/targets', icon: Goal },
      { label: 'Initiatives', to: '/reduction/initiatives', icon: ListTodo },
    ],
  },
  {
    label: 'Reports',
    items: [
      {
        label: 'SEDG disclosure',
        to: '/reports/sedg',
        icon: FileText,
        permission: { resource: 'reports', action: 'update' },
      },
      {
        label: 'ESG Ready',
        to: '/reports/esg-ready',
        icon: ClipboardCheck,
        permission: { resource: 'reports', action: 'update' },
      },
      {
        label: 'IFRS S1 & S2',
        to: '/reports/ifrs',
        icon: BookOpenCheck,
        permission: { resource: 'reports', action: 'update' },
      },
      // Everyone: Members read and download the documents
      { label: 'COSIRI', to: '/reports/cosiri', icon: Award },
    ],
  },
  {
    label: 'Company',
    items: [
      { label: 'Emission sources', to: '/settings/sources', icon: ListChecks },
      { label: 'Members', to: '/settings/members', icon: Users },
      { label: 'Company settings', to: '/settings/company', icon: Building2 },
    ],
  },
]
