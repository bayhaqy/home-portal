import { redirect } from 'next/navigation';

// The native-RDP info section was removed from the portal; old links go to the browser Remote Desktop.
export default function RdpRedirect(): never {
  redirect('/remote/desktop');
}
