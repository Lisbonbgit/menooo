'use client';

import { AppShell } from '@/components/AppShell';
import { CouriersManager } from '@/components/CouriersManager';

export default function DeliveryPage() {
  return (
    <AppShell title="Delivery">
      <CouriersManager />
    </AppShell>
  );
}
