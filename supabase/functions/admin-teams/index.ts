// FANTA CASTRONUOVO - Edge Function: admin-teams
//
// Gestisce gli account delle squadre con la Auth Admin API di Supabase.
// La chiave service_role e letta SOLO dalle variabili d'ambiente della
// funzione (SUPABASE_SERVICE_ROLE_KEY, fornita automaticamente da Supabase
// nelle Edge Functions): non va mai nel frontend o nel repository.
//
// Sicurezza:
// - richiede un JWT valido nell'header Authorization;
// - verifica che il chiamante abbia un profilo super_admin attivo;
// - solo dopo crea il client privilegiato per le operazioni Auth Admin.
//
// Credenziali squadre:
//   username = nome squadra esatto; password = codice numerico personale
//   di 6 cifre generato in modo casuale e restituito una sola volta al
//   Super Admin alla creazione/reset. La rinomina non cambia la password.
//   Email sintetica per Supabase Auth: slug(nome)@TEAM_EMAIL_DOMAIN.

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
function envKey(jsonName: string, legacyName: string): string {
  const raw = Deno.env.get(jsonName) ?? "";
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.default === "string" && parsed.default) {
        return parsed.default;
      }
      const first = Object.values(parsed ?? {}).find(
        (value) => typeof value === "string" && value,
      );
      if (typeof first === "string") return first;
    } catch {
      // Se non e JSON, usa il valore cosi com'e.
      return raw;
    }
  }
  return Deno.env.get(legacyName) ?? "";
}
const SUPABASE_ANON_KEY = envKey(
  "SUPABASE_PUBLISHABLE_KEYS",
  "SUPABASE_ANON_KEY",
);
const SERVICE_ROLE_KEY = envKey(
  "SUPABASE_SECRET_KEYS",
  "SUPABASE_SERVICE_ROLE_KEY",
);
const TEAM_EMAIL_DOMAIN =
  Deno.env.get("TEAM_EMAIL_DOMAIN") ?? "teams.fantacastronuovo.it";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Identica a slugifyTeamName in supabase.js.
function slugifyTeamName(teamName: string): string {
  return String(teamName || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "");
}
function teamNameToEmail(teamName: string): string {
  const slug = slugifyTeamName(teamName);
  return slug ? `${slug}@${TEAM_EMAIL_DOMAIN}` : "";
}

function generateNumericPassword(): string {
  const obvious = (value: string): boolean => {
    if (/^(\d)\1{5}$/.test(value)) return true;
    if (/^(\d{2})\1{2}$/.test(value) || /^(\d{3})\1$/.test(value)) return true;
    const digits = [...value].map(Number);
    const ascending = digits.every((digit, index) => index === 0 || digit === digits[index - 1] + 1);
    const descending = digits.every((digit, index) => index === 0 || digit === digits[index - 1] - 1);
    return ascending || descending;
  };
  const bytes = new Uint32Array(1);
  let value = "";
  do {
    crypto.getRandomValues(bytes);
    value = String(100000 + (bytes[0] % 900000));
  } while (obvious(value));
  return value;
}

function validTeamName(value: unknown): value is string {
  return typeof value === "string" &&
    value.trim().length >= 2 &&
    value.trim().length <= 80 &&
    slugifyTeamName(value).length > 0;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Metodo non consentito: usa POST." }, 405);
  }
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SERVICE_ROLE_KEY) {
    return json({ error: "Edge Function non configurata: variabili Supabase mancanti." }, 500);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return json({ error: "Autenticazione richiesta." }, 401);
  }

  // Client con il JWT del chiamante: verifica identita e profilo con RLS.
  const callerClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await callerClient.auth.getUser();
  if (userError || !userData?.user) {
    return json({ error: "Sessione non valida. Accedi di nuovo." }, 401);
  }
  const { data: callerProfile, error: profileError } = await callerClient
    .from("profiles")
    .select("id, team_name, role, active")
    .eq("id", userData.user.id)
    .single();
  if (profileError || !callerProfile) {
    return json({ error: "Profilo del chiamante non trovato." }, 403);
  }
  if (!callerProfile.active || callerProfile.role !== "super_admin") {
    return json({ error: "Operazione riservata al Super Admin attivo." }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Corpo della richiesta JSON non valido." }, 400);
  }
  const action = String(body.action ?? "");

  // Client privilegiato: creato solo dopo la verifica Super Admin.
  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    if (action === "list_teams") {
      const { data, error } = await admin
        .from("profiles")
        .select("id, username, team_name, role, active, created_at")
        .order("team_name", { ascending: true });
      if (error) throw error;
      return json({ teams: data ?? [] });
    }

    if (action === "create_team") {
      const teamName = typeof body.team_name === "string" ? body.team_name.trim() : "";
      if (!validTeamName(teamName)) {
        return json({ error: "Nome squadra non valido (2-80 caratteri)." }, 400);
      }
      const email = teamNameToEmail(teamName);

      const [byTeam, byUsername] = await Promise.all([
        admin.from("profiles").select("id").eq("team_name", teamName).limit(1),
        admin.from("profiles").select("id").eq("username", teamName).limit(1),
      ]);
      if (byTeam.error) throw byTeam.error;
      if (byUsername.error) throw byUsername.error;
      if ((byTeam.data?.length ?? 0) > 0 || (byUsername.data?.length ?? 0) > 0) {
        return json({ error: "Esiste gia una squadra con questo nome." }, 409);
      }

      const generatedPassword = generateNumericPassword();
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email,
        password: generatedPassword,
        email_confirm: true,
        user_metadata: { team_name: teamName },
      });
      if (createError || !created?.user) {
        const message = createError?.message ?? "Creazione utente Auth non riuscita.";
        const status = /already|exists|registered/i.test(message) ? 409 : 400;
        return json({ error: message }, status);
      }

      const { data: profile, error: insertError } = await admin
        .from("profiles")
        .insert({
          id: created.user.id,
          username: teamName,
          team_name: teamName,
          role: "admin",
          active: true,
        })
        .select("id, username, team_name, role, active, created_at")
        .single();
      if (insertError) {
        // Rollback: non lasciare un utente Auth senza profilo.
        await admin.auth.admin.deleteUser(created.user.id);
        return json({ error: "Profilo squadra non creato: " + insertError.message }, 400);
      }
      return json({ team: profile, generated_password: generatedPassword }, 201);
    }

    // Azioni su una squadra esistente.
    const profileId = typeof body.profile_id === "string" ? body.profile_id : "";
    if (!profileId) return json({ error: "profile_id mancante." }, 400);

    const { data: target, error: targetError } = await admin
      .from("profiles")
      .select("id, username, team_name, role, active")
      .eq("id", profileId)
      .single();
    if (targetError || !target) {
      return json({ error: "Squadra non trovata." }, 404);
    }
    if (target.role === "super_admin") {
      return json({
        error: "L'account Super Admin non si gestisce da questa funzione, per evitare blocchi di accesso.",
      }, 400);
    }

    if (action === "update_team") {
      const newName = typeof body.team_name === "string" ? body.team_name.trim() : "";
      if (!validTeamName(newName)) {
        return json({ error: "Nuovo nome squadra non valido (2-80 caratteri)." }, 400);
      }
      const [clashTeam, clashUsername] = await Promise.all([
        admin.from("profiles").select("id").neq("id", profileId).eq("team_name", newName).limit(1),
        admin.from("profiles").select("id").neq("id", profileId).eq("username", newName).limit(1),
      ]);
      if (clashTeam.error) throw clashTeam.error;
      if (clashUsername.error) throw clashUsername.error;
      if ((clashTeam.data?.length ?? 0) > 0 || (clashUsername.data?.length ?? 0) > 0) {
        return json({ error: "Esiste gia una squadra con questo nome." }, 409);
      }
      const { error: authError } = await admin.auth.admin.updateUserById(profileId, {
        email: teamNameToEmail(newName),
        email_confirm: true,
        user_metadata: { team_name: newName },
      });
      if (authError) return json({ error: authError.message }, 400);

      const { data: updated, error: updateError } = await admin
        .from("profiles")
        .update({ username: newName, team_name: newName })
        .eq("id", profileId)
        .select("id, username, team_name, role, active, created_at")
        .single();
      if (updateError) {
        return json({
          error: "Credenziali Auth aggiornate ma profilo non aggiornato: " + updateError.message,
        }, 500);
      }
      return json({ team: updated });
    }

    if (action === "reset_password") {
      const generatedPassword = generateNumericPassword();
      const { error } = await admin.auth.admin.updateUserById(profileId, {
        password: generatedPassword,
      });
      if (error) return json({ error: error.message }, 400);
      return json({
        ok: true,
        team_name: target.team_name,
        generated_password: generatedPassword,
      });
    }

    if (action === "deactivate_team" || action === "reactivate_team") {
      const active = action === "reactivate_team";
      const { data: updated, error: updateError } = await admin
        .from("profiles")
        .update({ active })
        .eq("id", profileId)
        .select("id, username, team_name, role, active, created_at")
        .single();
      if (updateError) return json({ error: updateError.message }, 400);

      // Ban/unban Auth come seconda barriera; il profilo active=false e
      // comunque verificato da RLS e dal frontend a ogni accesso.
      const { error: banError } = await admin.auth.admin.updateUserById(profileId, {
        ban_duration: active ? "none" : "876000h",
      });
      if (banError) {
        return json({
          error: "Profilo aggiornato, ma ban Auth non applicato: " + banError.message,
          team: updated,
        }, 500);
      }
      return json({ team: updated });
    }

    return json({ error: "Azione non riconosciuta: " + action }, 400);
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : typeof (error as { message?: unknown })?.message === "string"
      ? String((error as { message: string }).message)
      : "Errore interno Edge Function.";
    console.error("admin-teams error", message);
    return json({ error: message }, 500);
  }
});
