-- Fleet register: a lease now has a driver roster and a vehicle timeline (so substitutes/replacements and
-- multiple drivers are on record), each carrying its own expiring documents.

-- Drivers assigned to a lease over time. Several can be active at once (shifts); one is primary.
CREATE TABLE IF NOT EXISTS lease_drivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text,
  id_no text,                       -- iqama / national ID
  id_expiry date,                   -- iqama expiry
  license_no text,
  license_expiry date,
  assigned_from date,
  assigned_to date,                 -- null = still assigned
  is_primary boolean NOT NULL DEFAULT false,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lease_drivers_lease_idx ON lease_drivers(lease_id);

-- Vehicles that served a lease over time. Exactly one is current (assigned_to is null); a substitute or a
-- permanent replacement ends the previous car's period and becomes current.
CREATE TABLE IF NOT EXISTS lease_vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'primary',   -- primary | substitute | replacement
  make text, model text, year integer, color text,
  plate text, istimara text, istimara_expiry date, vin text,
  insurance_company text, insurance_policy_no text, insurance_expiry date,
  assigned_from date,
  assigned_to date,                 -- null = the car currently on the road
  reason text,                      -- why it changed, e.g. "accident — original in repair"
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lease_vehicles_lease_idx ON lease_vehicles(lease_id);

-- Insurance on the current car, mirrored onto the lease for the list view.
ALTER TABLE leases ADD COLUMN IF NOT EXISTS insurance_company text;
ALTER TABLE leases ADD COLUMN IF NOT EXISTS insurance_policy_no text;
ALTER TABLE leases ADD COLUMN IF NOT EXISTS insurance_expiry date;

-- Attribute an incident to who was driving and which car (original or substitute).
ALTER TABLE lease_events ADD COLUMN IF NOT EXISTS lease_driver_id uuid REFERENCES lease_drivers(id);
ALTER TABLE lease_events ADD COLUMN IF NOT EXISTS lease_vehicle_id uuid REFERENCES lease_vehicles(id);

-- Backfill: seed each existing lease's primary driver and primary vehicle from its current fields.
INSERT INTO lease_drivers (lease_id, name, phone, id_no, assigned_from, is_primary, created_by)
SELECT id, driver_name, driver_phone, driver_id_no, coalesce(start_date, created_at::date), true, created_by
FROM leases WHERE driver_name IS NOT NULL AND btrim(driver_name) <> '';

INSERT INTO lease_vehicles (lease_id, role, make, model, year, color, plate, istimara, istimara_expiry, vin, assigned_from, created_by)
SELECT id, 'primary', make, model, year, color, plate, istimara, istimara_expiry, vin, coalesce(start_date, created_at::date), created_by
FROM leases WHERE plate IS NOT NULL OR make IS NOT NULL OR istimara IS NOT NULL;
