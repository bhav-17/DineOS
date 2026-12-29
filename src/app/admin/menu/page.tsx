'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Archive, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  Select,
  Spinner,
} from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { MenuCsvPanel } from '@/components/admin/MenuCsvPanel';
import { formatINR } from '@/lib/utils';
import {
  ALLERGEN_LABELS,
  ALLERGEN_NOTES_MAX_LENGTH,
  ALLERGEN_SAFETY_DISCLAIMER,
  DIETARY_TAG_LABELS,
  getAllergenDeclarationStatus,
  SUPPORTED_ALLERGENS,
  SUPPORTED_DIETARY_TAGS,
  validateAllergenDeclaration,
  validateDietaryAndAllergens,
  type AllergenCode,
  type AllergenDeclaration,
  type DietaryTagCode,
} from '@/services/menu/allergens';
import type { AvailabilityWindow, Weekday } from '@/services/menu/availability';

interface CategoryRow {
  id: string;
  name: string;
}

interface CustomizationFormRow {
  groupName: string;
  optionType: 'VARIANT' | 'ADDON';
  name: string;
  priceDeltaRupees: string;
  isRequired: boolean;
  maxSelections: string;
  isAvailable: boolean;
}

interface MenuItemRow {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  pricePaise: number;
  imageUrl: string | null;
  dietaryType: 'VEG' | 'NON_VEG' | 'EGG' | 'VEGAN';
  dietaryTags?: DietaryTagCode[];
  allergenDeclaration?: AllergenDeclaration | null;
  prepTimeMinutes: number;
  availabilityWindows?: AvailabilityWindow[] | null;
  isAvailable: boolean;
  isPopular: boolean;
  isRecommended: boolean;
  customizations: Array<{
    id: string;
    groupName: string;
    optionType: 'VARIANT' | 'ADDON';
    name: string;
    priceDeltaPaise: number;
    isRequired: boolean;
    maxSelections: number;
    isAvailable: boolean;
  }>;
}

export default function AdminMenuPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [items, setItems] = useState<MenuItemRow[]>([]);
  const [catFilter, setCatFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MenuItemRow | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [form, setForm] = useState({
    categoryId: '',
    name: '',
    description: '',
    priceRupees: '199',
    imageUrl: '',
    dietaryType: 'VEG' as MenuItemRow['dietaryType'],
    prepTimeMinutes: '15',
    isAvailable: true,
    isPopular: false,
    isRecommended: false,
  });
  const [customizations, setCustomizations] = useState<CustomizationFormRow[]>([]);
  const [dietaryTags, setDietaryTags] = useState<DietaryTagCode[]>([]);
  const [allergenDeclared, setAllergenDeclared] = useState(false);
  const [containsAllergens, setContainsAllergens] = useState<AllergenCode[]>([]);
  const [mayContainAllergens, setMayContainAllergens] = useState<AllergenCode[]>([]);
  const [allergenReviewed, setAllergenReviewed] = useState(false);
  const [allergenNotes, setAllergenNotes] = useState('');
  const [allergenError, setAllergenError] = useState('');
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [availabilityWindows, setAvailabilityWindows] = useState<AvailabilityWindow[]>([]);

  const loadData = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/menu', { cache: 'no-store' });
      const json = await res.json();
      if (res.ok) {
        setCategories(json.categories || []);
        setItems(json.items || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void loadData(), 0);
    return () => clearTimeout(t);
  }, [loadData]);

  const openCreate = () => {
    setEditing(null);
    setForm({
      categoryId: categories[0]?.id || '',
      name: '',
      description: '',
      priceRupees: '199',
      imageUrl: '',
      dietaryType: 'VEG',
      prepTimeMinutes: '15',
      isAvailable: true,
      isPopular: false,
      isRecommended: false,
    });
    setCustomizations([]);
    setDietaryTags([]);
    setAllergenDeclared(false);
    setContainsAllergens([]);
    setMayContainAllergens([]);
    setAllergenReviewed(false);
    setAllergenNotes('');
    setAllergenError('');
    setScheduleEnabled(false);
    setAvailabilityWindows([]);
    setModalOpen(true);
  };

  const openEdit = (item: MenuItemRow) => {
    setEditing(item);
    setForm({
      categoryId: item.categoryId,
      name: item.name,
      description: item.description || '',
      priceRupees: (item.pricePaise / 100).toFixed(2).replace(/\.00$/, ''),
      imageUrl: item.imageUrl || '',
      dietaryType: item.dietaryType,
      prepTimeMinutes: String(item.prepTimeMinutes),
      isAvailable: item.isAvailable,
      isPopular: item.isPopular,
      isRecommended: item.isRecommended,
    });
    setDietaryTags(item.dietaryTags ?? []);
    if (item.allergenDeclaration) {
      setAllergenDeclared(true);
      setContainsAllergens(item.allergenDeclaration.contains ?? []);
      setMayContainAllergens(item.allergenDeclaration.mayContain ?? []);
      setAllergenReviewed(Boolean(item.allergenDeclaration.reviewed));
      setAllergenNotes(item.allergenDeclaration.notes ?? '');
    } else {
      setAllergenDeclared(false);
      setContainsAllergens([]);
      setMayContainAllergens([]);
      setAllergenReviewed(false);
      setAllergenNotes('');
    }
    setAllergenError('');
    setScheduleEnabled(item.availabilityWindows !== null && item.availabilityWindows !== undefined);
    setAvailabilityWindows(item.availabilityWindows ?? []);
    setCustomizations(
      item.customizations.map((c) => ({
        groupName: c.groupName,
        optionType: c.optionType,
        name: c.name,
        priceDeltaRupees: (c.priceDeltaPaise / 100).toString(),
        isRequired: c.isRequired,
        maxSelections: String(c.maxSelections),
        isAvailable: c.isAvailable,
      }))
    );
    setModalOpen(true);
  };

  const handleUploadImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/admin/menu/upload', { method: 'POST', body: fd });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Image upload failed', kind: 'error' });
        return;
      }
      setForm((prev) => ({ ...prev, imageUrl: json.url }));
      toast({ title: 'Image uploaded to menu storage', kind: 'success' });
    } finally {
      setUploading(false);
    }
  };

  const toggleDietaryTag = (tag: DietaryTagCode) => {
    setAllergenError('');
    setDietaryTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const toggleContainsAllergen = (code: AllergenCode) => {
    setAllergenError('');
    setContainsAllergens((prev) => {
      if (prev.includes(code)) {
        return prev.filter((c) => c !== code);
      }
      setMayContainAllergens((m) => m.filter((c) => c !== code));
      return [...prev, code];
    });
  };

  const toggleMayContainAllergen = (code: AllergenCode) => {
    setAllergenError('');
    setMayContainAllergens((prev) => {
      if (prev.includes(code)) {
        return prev.filter((c) => c !== code);
      }
      setContainsAllergens((c) => c.filter((item) => item !== code));
      return [...prev, code];
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setAllergenError('');

    if (allergenDeclared && !allergenReviewed) {
      const msg =
        'Confirm that this dish has been reviewed against the listed major allergens before saving, or remove the declaration.';
      setAllergenError(msg);
      toast({ title: msg, kind: 'error' });
      return;
    }

    const rawAllergenDeclaration = allergenDeclared
      ? {
          contains: containsAllergens,
          mayContain: mayContainAllergens,
          reviewed: allergenReviewed,
          notes: allergenNotes.trim() || null,
        }
      : null;

    const declValidation = validateAllergenDeclaration(rawAllergenDeclaration);
    if (!declValidation.valid) {
      setAllergenError(declValidation.error);
      toast({ title: declValidation.error, kind: 'error' });
      return;
    }

    const consistency = validateDietaryAndAllergens(dietaryTags, declValidation.declaration);
    if (!consistency.valid) {
      setAllergenError(consistency.error);
      toast({ title: consistency.error, kind: 'error' });
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        categoryId: form.categoryId,
        name: form.name,
        description: form.description,
        pricePaise: Math.round(Number(form.priceRupees) * 100),
        imageUrl: form.imageUrl.trim(),
        dietaryType: form.dietaryType,
        dietaryTags,
        allergenDeclaration: declValidation.declaration,
        prepTimeMinutes: Number(form.prepTimeMinutes),
        availabilityWindows: scheduleEnabled ? availabilityWindows : null,
        isAvailable: form.isAvailable,
        isPopular: form.isPopular,
        isRecommended: form.isRecommended,
        customizations: customizations.map((c, idx) => ({
          groupName: c.groupName,
          optionType: c.optionType,
          name: c.name,
          priceDeltaPaise: Math.round(Number(c.priceDeltaRupees || 0) * 100),
          isRequired: c.isRequired,
          maxSelections: Number(c.maxSelections || 1),
          isAvailable: c.isAvailable,
          displayOrder: idx,
        })),
      };

      const res = await fetch(editing ? `/api/admin/menu/${editing.id}` : '/api/admin/menu', {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not save dish', kind: 'error' });
        return;
      }
      toast({ title: editing ? 'Dish updated' : 'Dish added to menu', kind: 'success' });
      setModalOpen(false);
      await loadData();
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStock = async (item: MenuItemRow) => {
    const res = await fetch(`/api/admin/menu/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isAvailable: !item.isAvailable }),
    });
    if (res.ok) {
      toast({
        title: `${item.name} marked ${item.isAvailable ? 'out of stock' : 'available'}`,
        kind: 'success',
      });
      await loadData();
    }
  };

  const handleArchive = async (item: MenuItemRow) => {
    const res = await fetch(`/api/admin/menu/${item.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast({ title: `Archived ${item.name}`, kind: 'success' });
      await loadData();
    }
  };

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (catFilter !== 'ALL' && item.categoryId !== catFilter) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [catFilter, items, search]);

  if (loading) return <Spinner label="Loading menu catalog..." />;

  const catName = (id: string) => categories.find((c) => c.id === id)?.name || 'Category';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Menu management</h1>
          <Link href="/admin/preparation-stations" className="inline-flex items-center rounded-lg border border-[#171717]/15 bg-white px-3 py-2 text-xs font-semibold hover:bg-[#fafafa]">
            Preparation stations
          </Link>
          <Link href="/admin/menu/translations" className="inline-flex items-center rounded-lg border border-[#171717]/15 bg-white px-3 py-2 text-xs font-semibold hover:bg-[#fafafa]">
            Edit translations
          </Link>
          <p className="text-sm text-[#525252]">
            Configure dishes, prices, dietary labels, variants, add-ons, and live availability
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/admin/categories"
            className="inline-flex h-10 items-center rounded-lg border border-[#171717]/15 bg-white px-3.5 text-xs font-medium text-[#171717] hover:bg-[#fafafa]"
          >
            Categories ({categories.length})
          </Link>
          <Button onClick={openCreate} disabled={categories.length === 0}>
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            Add dish
          </Button>
        </div>
      </div>

      <MenuCsvPanel onImported={loadData} />

      {categories.length === 0 ? (
        <EmptyState
          title="Create a category first"
          subtitle="You need at least one active menu category before adding dishes."
          action={
            <Link
              href="/admin/categories"
              className="inline-flex h-9 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
            >
              Go to categories
            </Link>
          }
        />
      ) : (
        <>
          <Card className="p-4 flex flex-wrap gap-3 items-center justify-between">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCatFilter('ALL')}
                className={`min-h-8 rounded-lg px-3 text-xs font-medium ${
                  catFilter === 'ALL' ? 'bg-[#171717] text-white' : 'bg-[#f4f4f5] text-[#525252]'
                }`}
              >
                All ({items.length})
              </button>
              {categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCatFilter(c.id)}
                  className={`min-h-8 rounded-lg px-3 text-xs font-medium ${
                    catFilter === c.id ? 'bg-[#171717] text-white' : 'bg-[#f4f4f5] text-[#525252]'
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>
            <input
              type="search"
              aria-label="Search menu dishes"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search dishes..."
              className="h-9 w-full sm:w-56 rounded-lg border border-[#171717]/15 px-3 text-xs"
            />
          </Card>

          {filteredItems.length === 0 ? (
            <EmptyState
              title="No dishes found"
              subtitle="Add dishes to publish them to your QR dining menu."
              action={<Button onClick={openCreate}>Add first dish</Button>}
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredItems.map((item) => (
                <Card key={item.id} className="p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs text-[#737373]">{catName(item.categoryId)}</p>
                        <h2 className="text-base font-semibold text-[#171717] truncate">
                          {item.name}
                        </h2>
                      </div>
                      <span className="font-mono text-sm font-semibold tabular-nums text-[#171717]">
                        {formatINR(item.pricePaise)}
                      </span>
                    </div>
                    {item.description && (
                      <p className="text-xs text-[#525252] line-clamp-2">{item.description}</p>
                    )}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <Badge tone={item.isAvailable ? 'green' : 'red'}>
                        {item.isAvailable ? 'In stock' : 'Out of stock'}
                      </Badge>
                      <Badge tone="neutral">{item.dietaryType.replace('_', '-')}</Badge>
                      <Badge tone="neutral">{item.prepTimeMinutes}m</Badge>
                      {item.customizations.length > 0 && (
                        <Badge tone="accent">{item.customizations.length} options</Badge>
                      )}
                      {(() => {
                        const status = getAllergenDeclarationStatus(item.allergenDeclaration);
                        if (status === 'UNDECLARED') {
                          return <Badge tone="neutral">Allergens undeclared</Badge>;
                        }
                        if (status === 'NO_LISTED_ALLERGENS') {
                          return <Badge tone="green">Allergens reviewed</Badge>;
                        }
                        const containsCount = item.allergenDeclaration?.contains.length ?? 0;
                        const mayCount = item.allergenDeclaration?.mayContain.length ?? 0;
                        return (
                          <>
                            {status === 'DECLARED_UNREVIEWED' && (
                              <Badge tone="amber">Allergens unreviewed</Badge>
                            )}
                            {containsCount > 0 && (
                              <Badge tone="red">Contains: {containsCount}</Badge>
                            )}
                            {mayCount > 0 && (
                              <Badge tone="amber">May contain: {mayCount}</Badge>
                            )}
                          </>
                        );
                      })()}
                      {(item.dietaryTags ?? []).map((tag) => (
                        <Badge key={tag} tone="green">
                          {DIETARY_TAG_LABELS[tag]}
                        </Badge>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-[#171717]/8 pt-3">
                    <Button size="sm" variant="outline" onClick={() => void handleToggleStock(item)}>
                      {item.isAvailable ? 'Mark out of stock' : 'Mark available'}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => openEdit(item)}>
                      <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} />
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto"
                      aria-label={`Archive ${item.name}`}
                      onClick={() => void handleArchive(item)}
                    >
                      <Archive className="h-3.5 w-3.5 text-[#dc2626]" strokeWidth={1.75} />
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      <Modal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit ${editing.name}` : 'Add menu dish'}
        description="Menu changes do not alter historical order snapshots."
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Category"
              value={form.categoryId}
              onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select
              label="Dietary type"
              value={form.dietaryType}
              onChange={(e) =>
                setForm({ ...form, dietaryType: e.target.value as MenuItemRow['dietaryType'] })
              }
            >
              <option value="VEG">Veg</option>
              <option value="NON_VEG">Non-Veg</option>
              <option value="EGG">Egg</option>
              <option value="VEGAN">Vegan</option>
            </Select>
          </div>

          <Input
            label="Dish name"
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Paneer Tikka"
          />

          <Input
            label="Description"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Char-grilled cottage cheese with mint chutney"
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Base price (Rs.)"
              type="number"
              step="0.5"
              min="0"
              required
              value={form.priceRupees}
              onChange={(e) => setForm({ ...form, priceRupees: e.target.value })}
            />
            <Input
              label="Prep time (minutes)"
              type="number"
              min="0"
              max="240"
              required
              value={form.prepTimeMinutes}
              onChange={(e) => setForm({ ...form, prepTimeMinutes: e.target.value })}
            />
          </div>

          <div className="space-y-2">
            <Input
              label="Image URL (optional)"
              type="url"
              value={form.imageUrl}
              onChange={(e) => setForm({ ...form, imageUrl: e.target.value })}
              placeholder="https://..."
            />
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#171717]/15 px-3 py-1.5 text-xs font-medium text-[#525252] hover:bg-[#fafafa]">
              <Upload className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{uploading ? 'Uploading...' : 'Upload image to storage'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={uploading}
                onChange={handleUploadImage}
                className="sr-only"
              />
            </label>
          </div>

          <div className="grid gap-2 sm:grid-cols-3 text-xs">
            {[
              { key: 'isAvailable', label: 'Available' },
              { key: 'isPopular', label: 'Popular' },
              { key: 'isRecommended', label: 'Recommended' },
            ].map((t) => (
              <label
                key={t.key}
                className="flex items-center justify-between rounded-lg border border-[#171717]/10 px-3 py-2"
              >
                <span>{t.label}</span>
                <input
                  type="checkbox"
                  checked={form[t.key as 'isAvailable' | 'isPopular' | 'isRecommended']}
                  onChange={(e) => setForm({ ...form, [t.key]: e.target.checked })}
                  className="h-4 w-4 accent-[#c2410c]"
                />
              </label>
            ))}
          </div>

          <fieldset className="space-y-2.5 rounded-lg border border-[#171717]/15 p-3">
            <legend className="px-1 text-sm font-semibold text-[#171717]">
              Dietary tags
            </legend>
            <p className="text-xs text-[#525252]">
              Select any additional dietary attributes that apply to this dish.
            </p>
            <div className="flex flex-wrap gap-2">
              {SUPPORTED_DIETARY_TAGS.map((tag) => {
                const selected = dietaryTags.includes(tag);
                return (
                  <label
                    key={tag}
                    className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors ${
                      selected
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                        : 'border-[#171717]/12 bg-white text-[#525252] hover:bg-[#f4f4f5]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleDietaryTag(tag)}
                      className="h-3.5 w-3.5 accent-emerald-700"
                    />
                    <span>{DIETARY_TAG_LABELS[tag]}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <fieldset className="space-y-3 rounded-lg border border-[#171717]/15 p-3">
            <legend className="px-1 text-sm font-semibold text-[#171717]">
              Allergen declaration (restaurant-provided)
            </legend>
            <p className="text-xs text-[#525252]">{ALLERGEN_SAFETY_DISCLAIMER}</p>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs font-medium text-[#171717]">
                <input
                  type="checkbox"
                  checked={allergenDeclared}
                  onChange={(e) => {
                    setAllergenDeclared(e.target.checked);
                    setAllergenError('');
                  }}
                  className="h-4 w-4 accent-[#c2410c]"
                />
                <span>Provide allergen declaration for this dish</span>
              </label>
              {allergenDeclared && (
                <button
                  type="button"
                  onClick={() => {
                    setAllergenDeclared(false);
                    setContainsAllergens([]);
                    setMayContainAllergens([]);
                    setAllergenReviewed(false);
                    setAllergenNotes('');
                    setAllergenError('');
                  }}
                  className="text-xs font-medium text-[#dc2626] hover:underline"
                >
                  Remove declaration
                </button>
              )}
            </div>

            {!allergenDeclared ? (
              <p className="rounded-lg bg-[#f4f4f5] px-3 py-2 text-xs text-[#525252]">
                Currently undeclared. Customers will see &ldquo;Allergen info not provided — ask staff before ordering&rdquo;.
              </p>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-red-900">Contains</p>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {SUPPORTED_ALLERGENS.map((code) => {
                      const selected = containsAllergens.includes(code);
                      return (
                        <label
                          key={code}
                          className={`flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${
                            selected
                              ? 'border-red-400 bg-red-50 font-medium text-red-900'
                              : 'border-[#171717]/12 bg-white text-[#525252] hover:bg-[#fafafa]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleContainsAllergen(code)}
                            className="h-3.5 w-3.5 accent-red-700"
                          />
                          <span className="truncate">{ALLERGEN_LABELS[code]}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-amber-900">
                    May contain (traces / cross-contact risk)
                  </p>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {SUPPORTED_ALLERGENS.map((code) => {
                      const selected = mayContainAllergens.includes(code);
                      return (
                        <label
                          key={code}
                          className={`flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${
                            selected
                              ? 'border-amber-400 bg-amber-50 font-medium text-amber-900'
                              : 'border-[#171717]/12 bg-white text-[#525252] hover:bg-[#fafafa]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleMayContainAllergen(code)}
                            className="h-3.5 w-3.5 accent-amber-700"
                          />
                          <span className="truncate">{ALLERGEN_LABELS[code]}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <label className="flex items-start gap-2 rounded-lg border border-[#171717]/10 bg-[#fafafa] px-3 py-2 text-xs text-[#171717]">
                  <input
                    type="checkbox"
                    checked={allergenReviewed}
                    onChange={(e) => {
                      setAllergenReviewed(e.target.checked);
                      setAllergenError('');
                    }}
                    className="mt-0.5 h-4 w-4 accent-[#c2410c]"
                  />
                  <span>
                    I confirm this dish has been reviewed against the listed major allergens above.{' '}
                    (Required when providing a declaration.)
                  </span>
                </label>

                <div className="space-y-1">
                  <label htmlFor="admin-allergen-notes" className="block text-xs font-medium text-[#525252]">
                    Kitchen / cross-contamination note (optional)
                  </label>
                  <input
                    id="admin-allergen-notes"
                    value={allergenNotes}
                    onChange={(e) => setAllergenNotes(e.target.value)}
                    maxLength={ALLERGEN_NOTES_MAX_LENGTH}
                    placeholder="e.g. Fried in oil shared with wheat-battered items"
                    className="h-9 w-full rounded-lg border border-[#171717]/15 bg-white px-3 text-xs text-[#171717]"
                  />
                </div>
              </div>
            )}

            {allergenError && (
              <p role="alert" className="text-xs font-medium text-[#dc2626]">
                {allergenError}
              </p>
            )}
          </fieldset>

          <fieldset className="space-y-3 rounded-lg border border-[#171717]/15 p-3">
            <legend className="text-sm font-semibold text-[#171717]">Scheduled availability</legend>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={scheduleEnabled}
                onChange={(event) => {
                  setScheduleEnabled(event.target.checked);
                  if (event.target.checked && availabilityWindows.length === 0)
                    setAvailabilityWindows([{ day: 0, start: '09:00', end: '17:00' }]);
                }}
              />
              Limit ordering to specified restaurant-local days and times
            </label>
            <p className="text-xs text-[#525252]">
              Monday is day one. Times use the restaurant timezone. Overnight windows carry into the next day.
              Manual out-of-stock always overrides this schedule.
            </p>
            {scheduleEnabled && (
              <div className="space-y-2">
                {availabilityWindows.map((window, idx) => (
                  <div key={idx} className="flex flex-wrap items-end gap-2 rounded-lg border p-2">
                    <label className="flex-1 min-w-32 text-xs">Day
                      <select aria-label={`Weekday for window ${idx + 1}`}
                        value={window.day}
                        onChange={(event) => setAvailabilityWindows((current) =>
                          current.map((entry, i) => i === idx ? { ...entry, day: Number(event.target.value) as Weekday } : entry))}
                        className="mt-1 block h-10 w-full rounded-lg border px-2">
                        {['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map((day, i) =>
                          <option key={day} value={i}>{day}</option>)}
                      </select>
                    </label>
                    <label className="flex-1 min-w-24 text-xs">Start
                      <input type="time" required value={window.start}
                        onChange={(event) => setAvailabilityWindows((current) =>
                          current.map((entry, i) => i === idx ? { ...entry, start: event.target.value } : entry))}
                        className="mt-1 block h-10 w-full rounded-lg border px-2" />
                    </label>
                    <label className="flex-1 min-w-24 text-xs">End
                      <input type="time" required value={window.end}
                        onChange={(event) => setAvailabilityWindows((current) =>
                          current.map((entry, i) => i === idx ? { ...entry, end: event.target.value } : entry))}
                        className="mt-1 block h-10 w-full rounded-lg border px-2" />
                    </label>
                    <Button variant="outline" type="button" size="sm"
                      onClick={() => setAvailabilityWindows((current) => current.filter((_, i) => i !== idx))}>
                      Remove
                    </Button>
                  </div>
                ))}
                <Button type="button" variant="outline" size="sm"
                  onClick={() => setAvailabilityWindows((current) =>
                    [...current, { day: 0, start: '09:00', end: '17:00' }])}
                  disabled={availabilityWindows.length >= 56}>Add service window</Button>
                {availabilityWindows.length === 0 && (
                  <p role="alert" className="text-xs text-red-700">Add at least one window or disable scheduling.</p>
                )}
              </div>
            )}
          </fieldset>

          {/* Variants & Add-ons Builder */}
          <div className="border-t border-[#171717]/8 pt-3 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-[#171717]">
                Variants &amp; add-ons ({customizations.length})
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setCustomizations((prev) => [
                    ...prev,
                    {
                      groupName: 'Portion',
                      optionType: 'VARIANT',
                      name: '',
                      priceDeltaRupees: '0',
                      isRequired: false,
                      maxSelections: '1',
                      isAvailable: true,
                    },
                  ])
                }
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                Add option
              </Button>
            </div>

            {customizations.map((opt, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-[#171717]/10 bg-[#fafafa] p-3 space-y-2 text-xs"
              >
                <div className="grid gap-2 sm:grid-cols-3">
                  <input
                    required
                    placeholder="Group (e.g. Portion)"
                    value={opt.groupName}
                    onChange={(e) =>
                      setCustomizations((prev) =>
                        prev.map((c, i) => (i === idx ? { ...c, groupName: e.target.value } : c))
                      )
                    }
                    className="h-8 rounded border border-[#171717]/15 bg-white px-2"
                  />
                  <select
                    value={opt.optionType}
                    onChange={(e) =>
                      setCustomizations((prev) =>
                        prev.map((c, i) =>
                          i === idx
                            ? { ...c, optionType: e.target.value as 'VARIANT' | 'ADDON' }
                            : c
                        )
                      )
                    }
                    className="h-8 rounded border border-[#171717]/15 bg-white px-2"
                  >
                    <option value="VARIANT">Variant</option>
                    <option value="ADDON">Add-on</option>
                  </select>
                  <input
                    required
                    placeholder="Option name"
                    value={opt.name}
                    onChange={(e) =>
                      setCustomizations((prev) =>
                        prev.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c))
                      )
                    }
                    className="h-8 rounded border border-[#171717]/15 bg-white px-2"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1">
                      <span>+Rs.</span>
                      <input
                        type="number"
                        step="1"
                        value={opt.priceDeltaRupees}
                        onChange={(e) =>
                          setCustomizations((prev) =>
                            prev.map((c, i) =>
                              i === idx ? { ...c, priceDeltaRupees: e.target.value } : c
                            )
                          )
                        }
                        className="h-7 w-16 rounded border border-[#171717]/15 bg-white px-2"
                      />
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={opt.isRequired}
                        onChange={(e) =>
                          setCustomizations((prev) =>
                            prev.map((c, i) =>
                              i === idx ? { ...c, isRequired: e.target.checked } : c
                            )
                          )
                        }
                      />
                      <span>Required</span>
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setCustomizations((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-[#dc2626] hover:underline inline-flex items-center gap-1"
                  >
                    <Trash2 className="h-3 w-3" strokeWidth={1.75} />
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Save dish
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
