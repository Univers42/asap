const table = (name, titles, references = {}, fields = {}, label = "name") =>
  ({ name, titles, references, fields, label });

const people = ["Amina Diallo", "Irene Martín", "Sofia Costa", "Mateo Ruiz",
  "Leila Haddad", "Nora Jensen", "Luca Rossi", "Eva Novak", "María O'Neill"];
const places = ["Lavapiés", "Gràcia", "Ruzafa", "Triana", "Malasaña", "El Carmen"];
const catalog = (...names) => names;
const ticket = (prefix) => (id) => `${prefix}-${String(id).padStart(5, "0")}`;
const person = (id, random) => `${random.pick(people)} (${id})`;
const money = (min, max) => ({ kind: "money", min, max });
const qty = (min, max) => ({ kind: "integer", min, max });

export const domains = {
  postgres: [
    table("restaurants", places, {}, { seats: qty(28, 140) }),
    table("menu_items", catalog("Patatas bravas", "Bacalao", "Tortilla", "Flan de vainilla"),
      { restaurant_id: "restaurants" }, { unit_price: money(5, 28) }),
    table("customers", person),
    table("orders", ticket("ORDER"), { restaurant_id: "restaurants", customer_id: "customers" },
      { status: catalog("placed", "served", "voided"), tip: money(0, 20) }),
    table("order_items", ticket("LINE"), { order_id: "orders", menu_item_id: "menu_items" },
      { quantity: qty(1, 4), discount: money(0, 3) }),
  ],
  mysql: [
    table("categories", catalog("Office", "Kitchen", "Cycling", "Camping", "Electronics")),
    table("products", catalog("USB-C dock", "Enamel pan", "Floor pump", "Sleeping pad"),
      { category_id: "categories" }, { list_price: money(8, 460), stock: qty(0, 300) }),
    table("shoppers", person),
    table("purchases", ticket("WEB"), { shopper_id: "shoppers" },
      { status: catalog("pending", "shipped", "returned"), shipping_fee: money(0, 18) }),
    table("purchase_lines", ticket("SKU-LINE"), { purchase_id: "purchases", product_id: "products" },
      { quantity: qty(1, 6), unit_price: money(8, 460) }),
  ],
  mariadb: [
    table("departments", catalog("Cardiology", "Dermatology", "Primary Care", "Physiotherapy")),
    table("clinicians", person, { department_id: "departments" }),
    table("patients", person, {}, { birth_year: qty(1938, 2010) }),
    table("appointments", ticket("VISIT"), { clinician_id: "clinicians", patient_id: "patients" },
      { status: catalog("scheduled", "attended", "cancelled"), copay: money(0, 45) }),
    table("procedures", catalog("Blood pressure check", "Follow-up consultation", "Mobility assessment"),
      { appointment_id: "appointments" }, { billed_amount: money(30, 600) }),
  ],
  mongodb: [
    table("projects", catalog("Desktop sync", "Billing API", "Design system", "Mobile app")),
    table("contributors", person, { project_id: "projects" }),
    table("milestones", ticket("RELEASE"), { project_id: "projects" },
      { budget: money(500, 30000) }, "title"),
    table("issues", catalog("Fix stale cache", "Audit webhook retries", "Handle offline mode"),
      { milestone_id: "milestones", assignee_id: "contributors" },
      { status: catalog("open", "triage", "resolved"), priority: qty(1, 4) }, "title"),
    table("comments", catalog("Reproduced on current build", "Regression test added", "Needs product review"),
      { issue_id: "issues", author_id: "contributors" }),
  ],
  mssql: [
    table("teams", catalog("Payroll", "Operations", "Quality Assurance", "Customer Support")),
    table("job_grades", catalog("Associate", "Specialist", "Lead", "Director"),
      { team_id: "teams" }, { annual_base: money(36000, 125000) }),
    table("employees", person, { grade_id: "job_grades" },
      { status: catalog("active", "leave", "departed") }),
    table("timesheets", ticket("TIME"), { employee_id: "employees" },
      { hours: qty(20, 45), status: catalog("draft", "submitted", "approved") }),
    table("payroll_entries", catalog("Regular pay", "Overtime", "Allowance"),
      { timesheet_id: "timesheets" }, { gross_pay: money(40, 2600) }),
  ],
  redis: [
    table("games", catalog("Sky Rally", "Harbor Sprint", "Canyon Run")),
    table("seasons", ticket("SEASON"), { game_id: "games" }, { prize_pool: money(500, 5000) }),
    table("players", catalog("PixelFox", "OrbitDash", "MintRacer")),
    table("sessions", ticket("MATCH"), { season_id: "seasons", player_id: "players" },
      { status: catalog("queued", "playing", "finished"), duration_seconds: qty(30, 900) }),
    table("leaderboard_entries", ticket("SCORE"), { session_id: "sessions" },
      { score: qty(10, 100000), rank_points: qty(1, 1000) }),
  ],
  cockroach: [
    table("branches", places),
    table("clients", person, { branch_id: "branches" }),
    table("accounts", ticket("ACCOUNT"), { client_id: "clients" },
      { account_type: catalog("checking", "savings", "reserve"), balance: money(50, 90000) }),
    table("transfers", ticket("TRANSFER"), { from_account_id: "accounts", to_account_id: "accounts" },
      { status: catalog("initiated", "posted", "reversed"), amount: money(1, 5000) }),
    table("ledger_entries", ticket("POSTING"), { transfer_id: "transfers", account_id: "accounts" },
      { direction: catalog("debit", "credit"), amount: money(1, 5000) }),
  ],
  valkey: [
    table("sites", places),
    table("gateways", ticket("GATEWAY"), { site_id: "sites" }, { hardware_cost: money(60, 320) }),
    table("sensors", catalog("Thermistor", "Humidity probe", "Pressure transducer"),
      { gateway_id: "gateways" }, { status: catalog("online", "offline", "maintenance") }),
    table("readings", ticket("SAMPLE"), { sensor_id: "sensors" },
      { raw_value: qty(0, 4095), quality: catalog("valid", "estimated", "invalid") }),
    table("alerts", catalog("Battery low", "Threshold exceeded", "Heartbeat missed"),
      { reading_id: "readings" }, { severity: catalog("info", "warning", "critical") }),
  ],
  tidb: [
    table("depots", places),
    table("routes", ticket("LANE"), { origin_id: "depots", destination_id: "depots" },
      { distance_km: qty(25, 980) }),
    table("carriers", catalog("Iberian Parcel", "Atlantic Freight", "Metro Courier")),
    table("shipments", ticket("PARCEL"), { route_id: "routes", carrier_id: "carriers" },
      { status: catalog("booked", "in_transit", "delivered"), freight_charge: money(10, 460) }),
    table("tracking_events", catalog("Label scanned", "Loaded on truck", "Proof of delivery"),
      { shipment_id: "shipments", depot_id: "depots" }),
  ],
  ferretdb: [
    table("subjects", catalog("Web development", "Business Spanish", "Statistics", "Digital photography")),
    table("courses", catalog("Applied regression", "CSS fundamentals", "Studio lighting", "Spanish for work"),
      { subject_id: "subjects" }, { enrollment_fee: money(30, 330) }, "title"),
    table("learners", person),
    table("enrollments", ticket("ENROLL"), { course_id: "courses", learner_id: "learners" },
      { status: catalog("active", "completed", "withdrawn") }),
    table("submissions", catalog("Practice quiz", "Capstone draft", "Peer review"),
      { enrollment_id: "enrollments" }, { grade_percent: qty(0, 100) }, "title"),
  ],
  sqlite: [
    table("branches", places),
    table("books", catalog("A Field Guide to Tides", "The Lantern Archive", "Gardens of Valencia"),
      {}, { publication_year: qty(1955, 2025) }, "title"),
    table("patrons", person),
    table("copies", ticket("ACCESSION"), { book_id: "books", branch_id: "branches" },
      { replacement_cost: money(6, 90), condition: catalog("new", "good", "worn") }),
    table("loans", ticket("CHECKOUT"), { copy_id: "copies", patron_id: "patrons" },
      { status: catalog("open", "returned", "overdue"), late_fee: money(0, 12) }),
  ],
};

export const counts = [40, 360, 600, 1800, 2600];
