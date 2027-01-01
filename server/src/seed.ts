import pg from "pg";

// Invented people, farms and places. Any likeness is chance.
const at = "2027-01-01T06:00:00Z";
export const PEOPLE = {
  thandi: { id: "00000000-0000-4000-8000-000000000001", name: "Thandi (buys)", role: "customer" },
  pieter: { id: "00000000-0000-4000-8000-000000000002", name: "Pieter (buys)", role: "customer" },
  greenhill: { id: "00000000-0000-4000-8000-000000000003", name: "Nomsa, Groenkop Farm (sells)", role: "farmer" },
  sunrise: { id: "00000000-0000-4000-8000-000000000004", name: "Yusuf, Sonop Eggs (sells)", role: "farmer" },
  staff: { id: "00000000-0000-4000-8000-000000000005", name: "Lerato (FarmConnect staff)", role: "staff" },
} as const;

/** Puts the invented people in, once. Needs the administrator: no role of ours may. */
export async function seed(adminUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl, options: "-c search_path=farmconnect" });
  await client.connect();
  try {
    await client.query("BEGIN");
    for (const person of Object.values(PEOPLE)) {
      await client.query("INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
        [person.id, person.name, person.role, at]);
    }
    for (const [id, farm, suburb] of [
      [PEOPLE.greenhill.id, "Groenkop Farm", "Kliprand"], [PEOPLE.sunrise.id, "Sonop Eggs", "Mooidal"],
    ]) {
      await client.query(
        "INSERT INTO sellers (person_id, farm_name, suburb, vat_registered, created_at) VALUES ($1, $2, $3, false, $4) ON CONFLICT DO NOTHING",
        [id, farm, suburb, at]);
    }
    await client.query(
      `INSERT INTO pickup_points (id, name, address, created_at)
       VALUES ('00000000-0000-4000-8000-000000000010', 'Mielieville Community Hall', '1 Example Street, Mielieville', $1)
       ON CONFLICT DO NOTHING`, [at]);
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}
