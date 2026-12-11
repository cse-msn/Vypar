import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, UserCog, ShieldCheck, Ruler, Pencil, Trash2, Store, Palette, Shirt } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableWrap } from '@/components/ui/table';
import { LoadingScreen, Spinner } from '@/components/ui/spinner';
import { api, getApiError } from '@/lib/api';
import { qk } from '@/lib/queryKeys';
import { useAuth } from '@/context/AuthContext';
import { useSizeGroups, useCreateSizeGroup, useUpdateSizeGroup, useDeleteSizeGroup } from '@/hooks/sizeGroups';
import { useColors, useCreateColor, useUpdateColor, useDeleteColor } from '@/hooks/colors';
import { useFabrics, useCreateFabric, useUpdateFabric, useDeleteFabric } from '@/hooks/fabrics';
import type { Role, ShopDetails, SizeGroup, Color, Fabric, User } from '@/types';

function Field({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{value || '—'}</dd>
    </div>
  );
}

export default function Settings() {
  const { user: me } = useAuth();
  const qc = useQueryClient();
  const { data: users, isLoading } = useQuery({
    queryKey: qk.users,
    queryFn: async () => (await api.get('/auth/users')).data.data as User[],
  });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [editingShop, setEditingShop] = useState(false);
  const { data: shop } = useQuery({
    queryKey: ['shop-details'],
    queryFn: async () => (await api.get('/settings/shop')).data.data as ShopDetails,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: qk.users });

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Manage staff accounts and access."
        actions={<Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add user</Button>}
      />

      <Card className="mb-4">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-base"><Store className="h-4 w-4" /> Shop details</CardTitle>
            {me?.role === 'owner' && shop && (
              <Button variant="outline" size="sm" onClick={() => setEditingShop(true)}>
                <Pencil className="h-4 w-4" /> Edit
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {!shop ? (
            <Spinner className="h-5 w-5 text-primary" />
          ) : (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Field label="Shop name" value={shop.name} />
              <Field label="Phone" value={shop.phone} />
              <Field label="Email" value={shop.email} />
              <Field label="GSTIN" value={shop.gstin} />
              <Field label="State" value={shop.state ? `${shop.state}${shop.stateCode ? ` (${shop.stateCode})` : ''}` : undefined} />
              <Field label="Default HSN" value={shop.defaultHsn} />
              <Field label="Bank" value={shop.bank?.name} />
              <Field label="Account no." value={shop.bank?.account} />
              <Field label="IFSC" value={shop.bank?.ifsc} />
              <div className="col-span-2 sm:col-span-3">
                <dt className="text-xs text-muted-foreground">Address</dt>
                <dd className="text-sm font-medium">{shop.address || '—'}</dd>
              </div>
            </dl>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Shown on invoices, tags and the customer bill.{' '}
            {me?.role === 'owner' ? 'Use Edit to update them.' : 'Only the shop owner can change these.'}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><UserCog className="h-4 w-4" /> Users</CardTitle></CardHeader>
        <CardContent>
          {isLoading ? (
            <LoadingScreen />
          ) : (
            <TableWrap>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Edit</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users?.map((u) => (
                    <TableRow key={u._id}>
                      <TableCell className="font-medium">{u.name}{u._id === me?._id && <span className="ml-1 text-xs text-muted-foreground">(you)</span>}</TableCell>
                      <TableCell className="text-muted-foreground">{u.email}</TableCell>
                      <TableCell><Badge variant={u.role === 'owner' ? 'default' : 'secondary'}>{u.role}</Badge></TableCell>
                      <TableCell><Badge variant={u.active ? 'success' : 'destructive'}>{u.active ? 'active' : 'disabled'}</Badge></TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="sm" onClick={() => setEditing(u)}>Edit</Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableWrap>
          )}
        </CardContent>
      </Card>

      {me?.role === 'owner' && <SizeGroupsCard />}
      {me?.role === 'owner' && <ColorsCard />}
      {me?.role === 'owner' && <FabricsCard />}

      <Card className="mt-5">
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><ShieldCheck className="h-4 w-4" /> About</CardTitle></CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          MNM Fashion — unified inventory &amp; billing. Installable as an app from your browser's menu
          (“Install app” / “Add to Home Screen”). The server is the source of truth for all stock and
          financial records; billing requires an internet connection to keep inventory accurate.
        </CardContent>
      </Card>

      {adding && <AddUserDialog onClose={() => setAdding(false)} onDone={refresh} />}
      {editing && <EditUserDialog user={editing} isSelf={editing._id === me?._id} onClose={() => setEditing(null)} onDone={refresh} />}
      {editingShop && shop && <EditShopDialog shop={shop} onClose={() => setEditingShop(false)} />}
    </div>
  );
}

function EditShopDialog({ shop, onClose }: { shop: ShopDetails; onClose: () => void }) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: shop.name ?? '',
    phone: shop.phone ?? '',
    email: shop.email ?? '',
    gstin: shop.gstin ?? '',
    state: shop.state ?? '',
    stateCode: shop.stateCode ?? '',
    defaultHsn: shop.defaultHsn ?? '',
    address: shop.address ?? '',
    bankName: shop.bank?.name ?? '',
    bankAccount: shop.bank?.account ?? '',
    bankIfsc: shop.bank?.ifsc ?? '',
  });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  const save = async () => {
    if (!form.name.trim()) return toast.error('Shop name is required');
    setSaving(true);
    try {
      await api.put('/settings/shop', {
        name: form.name.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        gstin: form.gstin.trim(),
        state: form.state.trim(),
        stateCode: form.stateCode.trim(),
        defaultHsn: form.defaultHsn.trim(),
        address: form.address.trim(),
        bank: { name: form.bankName.trim(), account: form.bankAccount.trim(), ifsc: form.bankIfsc.trim() },
      });
      toast.success('Shop details updated');
      qc.invalidateQueries({ queryKey: ['shop-details'] });
      onClose();
    } catch (err) {
      toast.error(getApiError(err).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader><DialogTitle>Edit shop details</DialogTitle></DialogHeader>
        <div className="grid max-h-[65vh] gap-3 overflow-y-auto p-1.5 sm:grid-cols-2">
          <div className="sm:col-span-2"><Label>Shop name *</Label><Input value={form.name} onChange={set('name')} autoFocus /></div>
          <div><Label>Phone</Label><Input inputMode="tel" value={form.phone} onChange={set('phone')} /></div>
          <div><Label>Email</Label><Input type="email" value={form.email} onChange={set('email')} /></div>
          <div><Label>GSTIN</Label><Input value={form.gstin} onChange={set('gstin')} /></div>
          <div><Label>Default HSN</Label><Input value={form.defaultHsn} onChange={set('defaultHsn')} /></div>
          <div><Label>State</Label><Input value={form.state} onChange={set('state')} /></div>
          <div><Label>State code</Label><Input value={form.stateCode} onChange={set('stateCode')} /></div>
          <div className="sm:col-span-2"><Label>Address</Label><Input value={form.address} onChange={set('address')} /></div>
          <div><Label>Bank name</Label><Input value={form.bankName} onChange={set('bankName')} /></div>
          <div><Label>Account no.</Label><Input value={form.bankAccount} onChange={set('bankAccount')} /></div>
          <div><Label>IFSC</Label><Input value={form.bankIfsc} onChange={set('bankIfsc')} /></div>
        </div>
        <Button className="mt-2 w-full" onClick={save} disabled={saving}>
          {saving && <Spinner className="h-4 w-4" />} Save
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function AddUserDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'staff' as Role });
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!form.name.trim() || !form.email.trim() || form.password.length < 6) {
      return toast.error('Fill all fields (password ≥ 6 chars)');
    }
    setSaving(true);
    try {
      await api.post('/auth/register', form);
      toast.success('User added');
      onDone();
      onClose();
    } catch (err) {
      toast.error(getApiError(err).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Add user</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Name</Label><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><Label>Email</Label><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
          <div><Label>Password</Label><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
          <div>
            <Label>Role</Label>
            <Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v as Role })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="staff">Staff</SelectItem>
                <SelectItem value="owner">Owner</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button className="w-full" onClick={save} disabled={saving}>{saving && <Spinner className="h-4 w-4" />} Create user</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EditUserDialog({ user, isSelf, onClose, onDone }: { user: User; isSelf: boolean; onClose: () => void; onDone: () => void }) {
  const [role, setRole] = useState<Role>(user.role);
  const [active, setActive] = useState(user.active);
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const body: Record<string, unknown> = { role, active };
      if (password) body.password = password;
      await api.patch(`/auth/users/${user._id}`, body);
      toast.success('User updated');
      onDone();
      onClose();
    } catch (err) {
      toast.error(getApiError(err).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Edit {user.name}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as Role)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="staff">Staff</SelectItem>
                <SelectItem value="owner">Owner</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={active} disabled={isSelf} onChange={(e) => setActive(e.target.checked)} />
            Active {isSelf && <span className="text-xs text-muted-foreground">(can't disable yourself)</span>}
          </label>
          <div><Label>Reset password</Label><Input type="password" placeholder="Leave blank to keep" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          <Button className="w-full" onClick={save} disabled={saving}>{saving && <Spinner className="h-4 w-4" />} Save changes</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SizeGroupsCard() {
  const { data: groups, isLoading } = useSizeGroups();
  const del = useDeleteSizeGroup();
  const [editing, setEditing] = useState<SizeGroup | null | 'new'>(null);

  const remove = async (g: SizeGroup) => {
    if (!window.confirm(`Delete size group "${g.name}"? This only removes the template; existing products are unaffected.`)) return;
    try {
      await del.mutateAsync(g._id);
      toast.success('Size group deleted');
    } catch (err) {
      toast.error(getApiError(err).message);
    }
  };

  return (
    <Card className="mt-5">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-base"><Ruler className="h-4 w-4" /> Size groups</CardTitle>
        <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> Add size group</Button>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <LoadingScreen />
        ) : !groups?.length ? (
          <p className="py-4 text-sm text-muted-foreground">No size groups yet. Add one to use it when creating products.</p>
        ) : (
          <TableWrap>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Sizes</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((g) => (
                  <TableRow key={g._id}>
                    <TableCell className="font-medium">{g.name}</TableCell>
                    <TableCell className="text-muted-foreground">
                      <div className="flex flex-wrap gap-1">
                        {g.sizes.map((s) => <Badge key={s} variant="secondary">{s}</Badge>)}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="icon" aria-label="Edit" onClick={() => setEditing(g)}><Pencil className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" aria-label="Delete" onClick={() => remove(g)} disabled={del.isPending}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableWrap>
        )}
      </CardContent>
      {editing && <SizeGroupDialog group={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function SizeGroupDialog({ group, onClose }: { group: SizeGroup | null; onClose: () => void }) {
  const create = useCreateSizeGroup();
  const update = useUpdateSizeGroup(group?._id ?? '');
  const [name, setName] = useState(group?.name ?? '');
  const [sizes, setSizes] = useState(group?.sizes.join(', ') ?? '');

  const save = async () => {
    const sizeList = sizes.split(',').map((s) => s.trim()).filter(Boolean);
    if (!name.trim()) return toast.error('Name is required');
    if (!sizeList.length) return toast.error('Enter at least one size');
    const body = { name: name.trim(), sizes: sizeList };
    try {
      if (group) await update.mutateAsync(body);
      else await create.mutateAsync(body);
      toast.success(group ? 'Size group updated' : 'Size group added');
      onClose();
    } catch (err) {
      toast.error(getApiError(err).message);
    }
  };

  const pending = create.isPending || update.isPending;

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>{group ? 'Edit size group' : 'Add size group'}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Name</Label>
            <Input autoFocus placeholder="e.g. 20-24-28-32-36" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <Label>Sizes (comma separated)</Label>
            <Input placeholder="e.g. 20, 24, 28, 32, 36" value={sizes} onChange={(e) => setSizes(e.target.value)} />
            <p className="mt-1 text-xs text-muted-foreground">Order matters — sizes appear as columns in the product grid.</p>
          </div>
          <Button className="w-full" onClick={save} disabled={pending}>{pending && <Spinner className="h-4 w-4" />} Save</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ColorsCard() {
  const { data: colors, isLoading } = useColors();
  const del = useDeleteColor();
  const [editing, setEditing] = useState<Color | null | 'new'>(null);

  const remove = async (c: Color) => {
    if (!window.confirm(`Delete colour "${c.name}"? This only removes the option; existing products are unaffected.`)) return;
    try {
      await del.mutateAsync(c._id);
      toast.success('Colour deleted');
    } catch (err) {
      toast.error(getApiError(err).message);
    }
  };

  return (
    <Card className="mt-5">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-base"><Palette className="h-4 w-4" /> Colours</CardTitle>
        <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> Add colour</Button>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <LoadingScreen />
        ) : !colors?.length ? (
          <p className="py-4 text-sm text-muted-foreground">No colours yet. Add one to use it when creating products.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {colors.map((c) => (
              <div key={c._id} className="flex items-center gap-1 rounded-full border bg-muted/40 py-1 pl-3 pr-1 text-sm">
                <span className="font-medium">{c.name}</span>
                <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Edit" onClick={() => setEditing(c)}><Pencil className="h-3.5 w-3.5" /></Button>
                <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Delete" onClick={() => remove(c)} disabled={del.isPending}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
      {editing && <ColorDialog color={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function ColorDialog({ color, onClose }: { color: Color | null; onClose: () => void }) {
  const create = useCreateColor();
  const update = useUpdateColor(color?._id ?? '');
  const [name, setName] = useState(color?.name ?? '');

  const save = async () => {
    if (!name.trim()) return toast.error('Name is required');
    try {
      if (color) await update.mutateAsync({ name: name.trim() });
      else await create.mutateAsync({ name: name.trim() });
      toast.success(color ? 'Colour updated' : 'Colour added');
      onClose();
    } catch (err) {
      toast.error(getApiError(err).message);
    }
  };

  const pending = create.isPending || update.isPending;

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>{color ? 'Edit colour' : 'Add colour'}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Name</Label>
            <Input autoFocus placeholder="e.g. Royal Blue" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <Button className="w-full" onClick={save} disabled={pending}>{pending && <Spinner className="h-4 w-4" />} Save</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FabricsCard() {
  const { data: fabrics, isLoading } = useFabrics();
  const del = useDeleteFabric();
  const [editing, setEditing] = useState<Fabric | null | 'new'>(null);

  const remove = async (c: Fabric) => {
    if (!window.confirm(`Delete fabric "${c.name}"? This only removes the option; existing products are unaffected.`)) return;
    try {
      await del.mutateAsync(c._id);
      toast.success('Fabric deleted');
    } catch (err) {
      toast.error(getApiError(err).message);
    }
  };

  return (
    <Card className="mt-5">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-base"><Shirt className="h-4 w-4" /> Fabrics</CardTitle>
        <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> Add fabric</Button>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <LoadingScreen />
        ) : !fabrics?.length ? (
          <p className="py-4 text-sm text-muted-foreground">No fabrics yet. Add one to use it when creating products.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {fabrics.map((c) => (
              <div key={c._id} className="flex items-center gap-1 rounded-full border bg-muted/40 py-1 pl-3 pr-1 text-sm">
                <span className="font-medium">{c.name}</span>
                <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Edit" onClick={() => setEditing(c)}><Pencil className="h-3.5 w-3.5" /></Button>
                <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Delete" onClick={() => remove(c)} disabled={del.isPending}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
      {editing && <FabricDialog fabric={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function FabricDialog({ fabric, onClose }: { fabric: Fabric | null; onClose: () => void }) {
  const create = useCreateFabric();
  const update = useUpdateFabric(fabric?._id ?? '');
  const [name, setName] = useState(fabric?.name ?? '');

  const save = async () => {
    if (!name.trim()) return toast.error('Name is required');
    try {
      if (fabric) await update.mutateAsync({ name: name.trim() });
      else await create.mutateAsync({ name: name.trim() });
      toast.success(fabric ? 'Fabric updated' : 'Fabric added');
      onClose();
    } catch (err) {
      toast.error(getApiError(err).message);
    }
  };

  const pending = create.isPending || update.isPending;

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>{fabric ? 'Edit fabric' : 'Add fabric'}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Name</Label>
            <Input autoFocus placeholder="e.g. Chanderi Silk" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <Button className="w-full" onClick={save} disabled={pending}>{pending && <Spinner className="h-4 w-4" />} Save</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
