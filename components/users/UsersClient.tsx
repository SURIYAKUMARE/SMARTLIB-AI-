"use client";

import * as React from "react";
import { UserPlus, Shield, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import type { Profile, UserRole } from "@/types";

export function UsersClient({ currentUserId }: { currentUserId: string }) {
  const { toast } = useToast();
  const [users, setUsers] = React.useState<Profile[]>([]);
  const [canInviteUsers, setCanInviteUsers] = React.useState(false);
  const [loading, setLoading] = React.useState(true);

  const [newEmail, setNewEmail] = React.useState("");
  const [newName, setNewName] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [newRole, setNewRole] = React.useState<UserRole>("librarian");
  const [creating, setCreating] = React.useState(false);

  const loadUsers = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/users", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        users: Profile[];
        canInviteUsers: boolean;
      };
      setUsers(data.users ?? []);
      setCanInviteUsers(Boolean(data.canInviteUsers));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleUpdateUser = async (
    id: string,
    updates: { role?: UserRole; is_active?: boolean }
  ) => {
    const res = await fetch("/api/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, ...updates }),
    });
    const body = await res.json();
    if (!res.ok) {
      toast({
        title: "Update Failed",
        description: body.error ?? "Permission denied.",
        variant: "error",
      });
      return;
    }
    toast({ title: "Staff Permissions Updated", variant: "success" });
    void loadUsers();
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: newEmail,
          full_name: newName,
          password: newPassword,
          role: newRole,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        toast({
          title: "Create Staff Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      setNewEmail("");
      setNewName("");
      setNewPassword("");
      toast({ title: "Staff Account Created", variant: "success" });
      void loadUsers();
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <UserPlus className="h-5 w-5 text-[#065F46]" />
            <span>Add Library Staff Member</span>
          </CardTitle>
          <CardDescription>
            {canInviteUsers
              ? "Provision new Librarian or Administrator credentials directly."
              : "Staff can register via the sign-up tab (automatically assigned Librarian role), or add SUPABASE_SERVICE_ROLE_KEY on the server to provision accounts here."}
          </CardDescription>
        </CardHeader>
        {canInviteUsers && (
          <CardContent>
            <form onSubmit={handleCreateUser} className="grid grid-cols-1 gap-3 sm:grid-cols-5">
              <Input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Full Name"
              />
              <Input
                required
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="staff@college.edu"
              />
              <Input
                required
                type="password"
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Temp Password (8+ chars)"
              />
              <Select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
              >
                <option value="librarian">Librarian</option>
                <option value="administrator">Administrator</option>
              </Select>
              <Button type="submit" disabled={creating}>
                {creating && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Create User</span>
              </Button>
            </form>
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-[#065F46]" />
            <span>Registered Library Staff ({users.length})</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-[#64748B]">
              <Loader2 className="h-4 w-4 animate-spin text-[#065F46]" />
              <span>Loading staff list...</span>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[#64748B]">
                  <tr>
                    <th className="py-2.5">Name</th>
                    <th className="py-2.5">Email</th>
                    <th className="py-2.5">Role</th>
                    <th className="py-2.5">Active</th>
                    <th className="py-2.5">Joined</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td className="py-3 font-semibold text-[#0F172A]">
                        {u.full_name || "—"}{" "}
                        {u.id === currentUserId && <Badge variant="default">You</Badge>}
                      </td>
                      <td className="py-3 text-[#64748B]">{u.email}</td>
                      <td className="py-3">
                        <Select
                          value={u.role}
                          disabled={u.id === currentUserId}
                          onChange={(e) =>
                            void handleUpdateUser(u.id, { role: e.target.value as UserRole })
                          }
                          className="h-8 text-xs w-36"
                        >
                          <option value="librarian">Librarian</option>
                          <option value="administrator">Administrator</option>
                        </Select>
                      </td>
                      <td className="py-3">
                        <Switch
                          checked={u.is_active}
                          disabled={u.id === currentUserId}
                          onCheckedChange={(checked) =>
                            void handleUpdateUser(u.id, { is_active: checked })
                          }
                        />
                      </td>
                      <td className="py-3 font-mono text-[#64748B]">
                        {new Date(u.created_at).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
