import { isEmail } from './util';

/**
 * Form settings shared by the public form, the admin console and events:
 * which fields a form link asks for, and the standard Conditions of Entry.
 */

/** Fields a form can ask for beyond name + email (always required). */
export const FORM_FIELDS = ['phone', 'licence', 'residence', 'social', 'community', 'voucher', 'notes', 'family'] as const;
export type FormField = (typeof FORM_FIELDS)[number];
export type FieldMode = 'required' | 'optional' | 'off';
export type FormConfig = Record<FormField, FieldMode>;

/** The full form, exactly as it worked before fields could be chosen. */
export const FULL_FORM: FormConfig = { phone: 'required', licence: 'required', residence: 'required', social: 'optional', community: 'optional', voucher: 'optional', notes: 'optional', family: 'optional' };
/** Basic details only: name, email, phone. */
export const BASIC_FORM: FormConfig = { phone: 'required', licence: 'off', residence: 'off', social: 'off', community: 'off', voucher: 'off', notes: 'off', family: 'off' };

const MODES: FieldMode[] = ['required', 'optional', 'off'];

/** Reads a stored or submitted field config; anything missing or unknown falls back to the full form. */
export function parseFields(v: unknown): FormConfig {
  let raw: any = v;
  if (typeof v === 'string') {
    if (!v) return { ...FULL_FORM };
    try { raw = JSON.parse(v); } catch { return { ...FULL_FORM }; }
  }
  const out = { ...FULL_FORM };
  if (raw && typeof raw === 'object') for (const k of FORM_FIELDS) if (MODES.includes(raw[k])) out[k] = raw[k];
  if (out.family === 'required') out.family = 'optional'; // nobody has to bring someone
  return out;
}

/** True when the form asks for anything beyond the first page (so unknown people get a second page). */
export const hasMorePage = (f: FormConfig) => (['licence', 'residence', 'social', 'community', 'voucher', 'notes', 'family'] as FormField[]).some((k) => f[k] !== 'off');

/* ============================== custom form builder ============================== */

/** Field types the owner can give a custom field. */
export const FIELD_TYPES = ['text', 'textarea', 'email', 'phone', 'number', 'date', 'select', 'checkbox', 'file'] as const;
export type FieldType = (typeof FIELD_TYPES)[number] | 'licence' | 'voucher' | 'family';
export type FieldDef = { id: string; label: string; type: FieldType; help: string; options: string[]; builtin: boolean; archived: boolean };
export type LayoutItem = { id: string; required: boolean };
export type FormPage = { title: string; items: LayoutItem[] };
export type Layout = { pages: FormPage[] };

/** Built-in fields stored on the guest record (column per field). */
export const BUILTIN_COLUMNS: Record<string, string> = { email: 'email', phone: 'phone', residence: 'residence', social: 'social_handle', community: 'community', notes: 'accompanying' };
/** Longest answer kept per field (built-ins keep their old limits). */
const MAXLEN: Record<string, number> = { fname: 60, lname: 60, email: 254, phone: 30, residence: 120, social: 80, community: 120, notes: 500 };
/** Fields that need the upload step, so they cannot sit on the first page (which only checks who the person is). */
export const UPLOAD_TYPES = new Set(['licence', 'family', 'file']);
export const MAX_PAGES = 10, MAX_ITEMS = 40;

/** Reads a form_fields row. */
export function fieldFromRow(r: any): FieldDef {
  let options: string[] = [];
  try { const o = JSON.parse(r.options || '[]'); if (Array.isArray(o)) options = o.map(String); } catch { /* none */ }
  return { id: r.id, label: r.label, type: r.type, help: r.help || '', options, builtin: !!r.builtin, archived: !!r.archived };
}

/** A form link made before the builder: the old field settings as pages (page 1 identity, page 2 everything else). */
export function legacyLayout(F: FormConfig): Layout {
  const p1: LayoutItem[] = [{ id: 'fname', required: true }, { id: 'lname', required: true }, { id: 'email', required: true }];
  if (F.phone !== 'off') p1.push({ id: 'phone', required: F.phone === 'required' });
  const more = (['social', 'residence', 'community', 'voucher', 'notes', 'licence', 'family'] as FormField[])
    .filter((k) => F[k] !== 'off').map((k) => ({ id: k, required: F[k] === 'required' && k !== 'family' }));
  return { pages: [{ title: '', items: p1 }, ...(more.length ? [{ title: 'More information', items: more }] : [])] };
}
export const PRESETS = { basic: legacyLayout(BASIC_FORM), full: legacyLayout(FULL_FORM) };

/** The layout a link uses: its own if it has one, otherwise built from its old field settings. */
export function linkLayout(layout: string | null | undefined, fields: string | null | undefined): Layout {
  if (layout) {
    try {
      const l = JSON.parse(layout);
      if (l && Array.isArray(l.pages) && l.pages.length && l.pages.every((p: any) => Array.isArray(p?.items))) {
        return { pages: l.pages.map((p: any) => ({ title: String(p.title || ''), items: p.items.map((i: any) => ({ id: String(i.id), required: !!i.required })) })) };
      }
    } catch { /* fall through */ }
  }
  return legacyLayout(parseFields(fields || ''));
}

/** required | optional | off for one field anywhere in the form. */
export function modeOf(l: Layout, id: string): FieldMode {
  for (const p of l.pages) for (const i of p.items) if (i.id === id) return i.required ? 'required' : 'optional';
  return 'off';
}
export const laterItems = (l: Layout) => l.pages.slice(1).flatMap((p) => p.items);

/**
 * Checks a layout an admin built. Only fields from the library may be used; archived ones only if the form already had them.
 * Rules that keep the guest flow working: first + last name (required) and email or phone on page 1, no uploads on page 1.
 */
export function validateLayout(raw: any, defs: Map<string, FieldDef>, keep: Set<string> = new Set()): Layout | string {
  if (!raw || !Array.isArray(raw.pages) || !raw.pages.length) return 'Add at least one page.';
  if (raw.pages.length > MAX_PAGES) return `A form can have up to ${MAX_PAGES} pages.`;
  const seen = new Set<string>();
  const pages: FormPage[] = [];
  for (let n = 0; n < raw.pages.length; n++) {
    const p = raw.pages[n];
    if (!p || !Array.isArray(p.items)) return `Page ${n + 1} is not valid.`;
    const items: LayoutItem[] = [];
    for (const it of p.items) {
      const id = typeof it?.id === 'string' ? it.id : '';
      const d = defs.get(id);
      if (!d) return 'That field is not in the field library.';
      if (d.archived && !keep.has(id)) return `"${d.label}" has been retired from the field library and cannot be added.`;
      if (seen.has(id)) return `"${d.label}" is on the form twice.`;
      seen.add(id);
      if (n === 0 && UPLOAD_TYPES.has(d.type)) return `"${d.label}" needs an upload, so put it on page 2 or later.`;
      items.push({ id, required: id === 'fname' || id === 'lname' ? true : d.type === 'family' ? false : !!it.required });
    }
    if (!items.length && n === 0) return 'Page 1 needs fields.';
    if (items.length) pages.push({ title: typeof p.title === 'string' ? p.title.trim().slice(0, 80) : '', items });
  }
  if (seen.size > MAX_ITEMS) return `A form can have up to ${MAX_ITEMS} fields.`;
  const first = new Set(pages[0].items.map((i) => i.id));
  if (!first.has('fname') || !first.has('lname')) return 'First name and last name must be on page 1.';
  if (!first.has('email') && !first.has('phone')) return 'Put email or phone on page 1, so returning guests can be recognised.';
  return { pages };
}

/** Checks a new or edited custom field from the owner. */
export function validateFieldDef(b: any, existing?: FieldDef): { label: string; type: FieldType; help: string; options: string[] } | string {
  const label = typeof b?.label === 'string' ? b.label.trim().replace(/[<>]/g, '').slice(0, 120) : '';
  if (!label) return 'Give the field a name.';
  const type = (existing ? existing.type : b?.type) as FieldType;
  if (!existing && !(FIELD_TYPES as readonly string[]).includes(type)) return 'Pick a field type.';
  const help = typeof b?.help === 'string' ? b.help.trim().slice(0, 300) : '';
  let options: string[] = [];
  if (type === 'select') {
    const raw = Array.isArray(b?.options) ? b.options : [];
    options = [...new Set(raw.map((o: unknown) => String(o ?? '').trim().slice(0, 80)).filter(Boolean))] as string[];
    if (!options.length) return 'A drop-down needs at least one choice.';
    if (options.length > 50) return 'Up to 50 choices.';
  }
  return { label, type, help, options };
}

/** Checks one typed answer (not uploads, licence, voucher or family). Returns the value to store, or { error }. */
export function checkValue(d: FieldDef, raw: unknown, required: boolean): string | { error: string } {
  const max = MAXLEN[d.id] ?? (d.type === 'textarea' ? 2000 : 200);
  let v = typeof raw === 'string' ? raw.trim().slice(0, max) : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : '';
  if (d.id === 'fname' || d.id === 'lname') v = v.replace(/[<>]/g, '');
  if (d.type === 'checkbox') v = v && v !== 'false' && v !== '0' ? 'Yes' : '';
  if (!v) return required ? { error: d.type === 'checkbox' ? `Please tick "${d.label}".` : `Please fill in "${d.label}".` } : '';
  switch (d.type) {
    case 'email': v = v.toLowerCase(); return isEmail(v) ? v : { error: 'Enter a valid email address.' };
    case 'phone': { const n = v.replace(/\D/g, '').length; return n >= 8 && n <= 15 ? v : { error: 'Enter a valid phone number.' }; }
    case 'number': return /^-?\d{1,12}(\.\d{1,4})?$/.test(v) ? v : { error: `"${d.label}" must be a number.` };
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? v : { error: `Enter a valid date for "${d.label}".` };
    case 'select': return d.options.includes(v) ? v : { error: `Choose an option for "${d.label}".` };
    default: return v;
  }
}

/** Public shape of a form for the guest page: pages with each field's label, type, help and choices. */
export function publicLayout(l: Layout, defs: Map<string, FieldDef>) {
  return l.pages.map((p) => ({
    title: p.title,
    items: p.items.filter((i) => defs.has(i.id)).map((i) => { const d = defs.get(i.id)!; return { id: d.id, label: d.label, type: d.type, help: d.help, options: d.options, required: i.required }; }),
  }));
}

/**
 * Standard Conditions of Entry, used when an event has none of its own.
 * Format: blank line between paragraphs; a line starting with "# " is a heading.
 */
export const DEFAULT_CONDITIONS = "Sunday 6 December 2026 | Rainforest Green and Liana Lounge, South Bank Parklands, Brisbane\n\n# 1. APPLICATION\n\nThese conditions apply to every person who enters the event area. By entering, you agree to be bound by them. The event is organised by Chabad Brisbane (the Organiser) with the approval of South Bank Corporation (SBC). These Conditions of Entry apply within the designated event area approved by South Bank Corporation. The event boundaries and designated entry and exit points have been identified on the approved event site plan and may be provided upon written request.\n\n# 2. ADMISSION\n\nEntry is free. All attendees must pass through the security screening point at the entry, including a metal detector, before entering the event area. The Organiser may refuse entry to, or ask to leave, any person on reasonable grounds relating to safety, security, crowd capacity, behaviour, or a breach of these conditions or of a lawful direction from security staff, SBC, police or emergency services. Admission decisions are made on the basis of safety, behaviour and capacity. Security staff reserve the right to refuse entry for any reason they deem necessary based on these terms. Any person who refuses to comply with lawful directions from security personnel, or who refuses to leave the event area when directed to do so on reasonable safety, security, public order or behavioural grounds, may be referred to police immediately. This provision applies both to persons seeking admission and to attendees who have already entered the event area. Any action taken by security personnel will be in accordance with applicable laws and their lawful authority.\n\n# 3. CAPACITY AND ENTRY POINTS\n\nEntry to the event area is permitted only through the designated security screening entrance. All attendees must complete the required security screening before admission. Following successful screening, security personnel will issue and apply an identification wristband. Attendees who leave the event area must present their wristband and undergo security screening again before re-entry. Wristbands must remain visible and must not be transferred to another person. Entry through fences, emergency exits, restricted areas or any access point other than the designated entrance is prohibited, except where expressly authorised. Admission and re-entry may be temporarily suspended or restricted for safety, security or crowd capacity reasons. Emergency access and evacuation routes must remain clear at all times.\n\n# 4. SECURITY SCREENING\n\nAs a condition of entry, all attendees and their bags must pass through security screening by licensed or supervised by licensed security staff, which may include a walk-through or handheld metal detector and a bag check. All patrons wishing to enter the venue must go through security screening including bag checks. Any person who does not consent to screening will be refused entry. This does not limit any power that police have by law. All security screening will be conducted respectfully and professionally, with appropriate consideration for individual privacy, dignity, disabilities, mobility requirements and medical needs. Reasonable adjustments and alternative screening methods will be provided where appropriate, including for attendees with medical devices, mobility aids or other accessibility requirements. All screening will be conducted in accordance with applicable laws and the authority of licensed security personnel.\n\n# 5. PROHIBITED ITEMS\n\nThe following may not be brought into the event area: weapons or anything that could be used as a weapon (including knives), explosives, fireworks and flares, glass bottles and containers, illegal drugs, alcohol, drones, bags or backpacks larger than A4 size (approximately 30 cm x 21 cm), and any item that security staff reasonably consider a risk to safety. Assistance animals are welcome. Other animals are not permitted. Banners, flags, signs or placards may be refused where they are threatening, abusive or likely to disrupt the event. Organised protests or demonstrations are not permitted inside the event area. Flags other than the Australian National Flag are not permitted in the event area, and security personnel will not allow them to be brought in, except flags authorised in advance by the Organiser. This rule applies equally to all attendees. Any person carrying a prohibited item may be refused entry until the item has been removed from the event area. The Organiser and security personnel are not responsible for storing or safeguarding prohibited items and will be discarded upon entry. Attendees must not touch, move, open or interfere with any suspicious or unattended item. Any suspicious or unattended item must be reported immediately to security personnel or police.\n\n# 6. BEHAVIOUR\n\nAll attendees must behave safely and respectfully. Threatening, abusive, harassing or vilifying behaviour, climbing on structures, fences or equipment, tampering with equipment, and smoking or vaping in the event area are not permitted. Attendees must follow the directions of security staff, event staff, SBC, police and emergency services. A person who breaches these conditions may be removed from the event and refused re-entry. Attendees must comply with all lawful directions issued by security personnel, event staff, police and emergency services. Any person whose behaviour presents a safety or security concern, threatens others, disrupts public order or breaches these Conditions of Entry may be directed to leave the event area. Where a person refuses to comply with a lawful direction or refuses to leave, police may be requested to attend and manage the situation. The display, distribution or recitation of any symbol, image or expression that is prohibited under Queensland law is not permitted in the event area, and may be reported to police.\n\n# 7. CHILDREN\n\nChildren must be supervised by a parent or guardian at all times. Event staff and volunteers are not responsible for supervising children. If a child is lost, or you find a child who is lost, please go to the information point or tell any security or event staff member immediately.\n\n# 8. ACTIVITIES AND FOOD\n\nParticipation in activities is voluntary and must follow the instructions of activity staff. Some activities have age or size limits. Food may contain allergens. Please speak to the food staff before eating if you have an allergy.\n\n# 9. HEALTH AND SAFETY\n\nA designated first aid station will be available during the event. Its location will be identified on the event map and confirmed before the event. Attendees must immediately report any injury, medical emergency, suspicious activity, unattended item or safety hazard to security or event staff. In the event of an emergency or evacuation, all attendees must follow the lawful directions of security personnel, police and emergency services. Emergency instructions may be communicated through public announcements or directly by authorised personnel. Attendees must keep emergency access and evacuation routes clear and must not obstruct emergency personnel.\n\n# 10. PHOTOGRAPHY AND FILMING\n\nThe event may be photographed and filmed for the Organiser's records and for community communications. By entering, you consent to being photographed or filmed in general crowd scenes. If you do not wish to appear, please tell event staff. Images in which children are individually identifiable will not be published without parent or guardian consent. Commercial filming, drones and live streaming by attendees for commercial purposes are not permitted without the Organiser's written approval. Only pre-approved patrons may film or take photos with professional equipment, by entering, you agree that you make be asked to leave if filmed.\n\n# 11. PERSONAL PROPERTY\n\nYou are responsible for your own belongings. To the extent permitted by law, the Organiser and SBC are not responsible for lost, stolen or damaged property.\n\n# 12. LIABILITY\n\nNothing in these conditions excludes, restricts or modifies any right or remedy that you have under the Australian Consumer Law or any other law that cannot be excluded. Subject to that, and to the extent permitted by law, the Organiser is not liable for any loss or damage caused by the acts of third parties, or by an attendee's failure to follow these conditions or the directions of security and event staff.\n\n# 13. CHANGES, WEATHER AND CANCELLATION\n\nThe program, layout and entry arrangements may change, and the event may be paused, shortened, relocated or cancelled at short notice because of weather, safety, security or a direction from SBC, police or emergency services.\n\n# 14. PRIVACY\n\nPersonal information collected for the event (for example RSVP or registration details) is used to manage the event, including security and safety, and may be shared with the security provider, SBC, police and emergency services where needed. Contact: Tanya Baytelman, Event Manager, kachorro6@hotmail.com.\n\n# 15. CONTACT\n\nEvent information point and enquiries: Tanya Baytelman, Event Manager, 0426 428 385, kachorro6@hotmail.com. Security and first aid points will be shown on the event map at the entry.";
