import { ALLERGENS, CITY_NAMES, DIETS, type Profile } from './api';

type Editable = Pick<Profile, 'address' | 'city' | 'diet' | 'allergens' | 'budget'>;
export const BLANK_PROFILE: Editable = { address: '', city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 };

/** Address and food rules, shared by sign-up and the profile editor. */
export function ProfileFields({ value, onChange }: { value: Editable; onChange: (v: Editable) => void }) {
  const set = (part: Partial<Editable>) => onChange({ ...value, ...part });
  return (
    <>
      <label className="field">Delivery address
        <input required minLength={3} maxLength={200} autoComplete="street-address" value={value.address} onChange={(e) => set({ address: e.target.value })} placeholder="12, 4th Cross, Indiranagar" />
      </label>
      <div className="pair">
        <label className="field">City
          <select value={value.city} onChange={(e) => set({ city: e.target.value })}>{CITY_NAMES.map((c) => <option key={c}>{c}</option>)}</select>
        </label>
        <label className="field">Budget per order, ₹
          <input type="number" min={1} max={100000} value={value.budget ?? ''} onChange={(e) => set({ budget: e.target.value ? Number(e.target.value) : null })} placeholder="No limit" />
        </label>
      </div>
      <fieldset className="choices"><legend>I eat</legend>
        {DIETS.map(([id, label]) => (
          <label key={id}><input type="radio" name="diet" checked={value.diet === id} onChange={() => set({ diet: id })} /><span>{label}</span></label>
        ))}
      </fieldset>
      <fieldset className="choices"><legend>I am allergic to</legend>
        {ALLERGENS.map(([id, label]) => (
          <label key={id}>
            <input type="checkbox" checked={value.allergens.includes(id)}
              onChange={(e) => set({ allergens: e.target.checked ? [...value.allergens, id] : value.allergens.filter((a) => a !== id) })} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
    </>
  );
}
