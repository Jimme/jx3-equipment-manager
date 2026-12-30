from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from .domain import EQUIPMENT_TYPES

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Grade = Annotated[int, Field(strict=True, gt=0, le=2147483647)]
Nonnegative = Annotated[int, Field(strict=True, ge=0, le=2147483647)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NamedInput(Input):
    name: Name
    sort_order: Annotated[int, Field(strict=True, ge=0, le=100000)] = 0
    archived: bool = False
    expected_version: Nonnegative | None = None
    request_id: Annotated[str, StringConstraints(min_length=1, max_length=100)] | None = None


class ManagementPatch(Input):
    expected_version: Nonnegative
    request_id: Annotated[str, StringConstraints(min_length=1, max_length=100)] | None = None
    name: Name | None = None
    sort_order: Annotated[int, Field(strict=True, ge=0, le=100000)] | None = None
    archived: Annotated[bool, Field(strict=True)] | None = None


class RaidCDInput(Input):
    enabled: Annotated[bool, Field(strict=True)]
    expected_version: Nonnegative


class RaidEntry(Input):
    key: Annotated[str, Field(pattern=r'^(10|25pt|25yx|[0-9a-f]{32})$')] | None = None
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)]
    visible: Annotated[bool, Field(strict=True)]
    auto: Annotated[bool, Field(strict=True)]
    days: list[Annotated[int, Field(strict=True, ge=0, le=6)]] = Field(min_length=1, max_length=7)
    time: Annotated[str, Field(pattern=r'^([01][0-9]|2[0-3]):[0-5][0-9]$')]

    @field_validator('days')
    @classmethod
    def unique_days(cls, days):
        if len(set(days)) != len(days):
            raise ValueError('重置星期不能重复')
        return sorted(days)


class RaidListInput(Input):
    expected_version: Nonnegative
    entries: list[RaidEntry] = Field(max_length=64)
    delete_key: str | None = None

    @model_validator(mode='after')
    def unique(self):
        if len({e.name.casefold() for e in self.entries}) != len(self.entries):
            raise ValueError('副本名称不能重复')
        if len({e.key for e in self.entries}) != len(self.entries):
            raise ValueError('副本编号不能重复')
        return self


class RaidCheckInput(Input):
    cleared: Annotated[bool, Field(strict=True)]
    expected_version: Nonnegative | None = None
    period: str | None = None


class CycleInput(Input):
    copy_id: str | None = None
    expected_scope: str | None = None
    name: Name
    expected_version: Nonnegative | None = None
    socket_exempt_types: Annotated[str, StringConstraints(max_length=80)] | None = None
    request_id: Annotated[str, StringConstraints(min_length=1, max_length=100)] | None = None

    @field_validator('socket_exempt_types')
    @classmethod
    def valid_exemptions(cls, value):
        if not value:
            return value
        items = value.split(',')
        allowed = EQUIPMENT_TYPES[:-1]
        if len(set(items)) != len(items) or not set(items) <= set(allowed):
            raise ValueError('请选择不同的非戒指部位')
        return ','.join(kind for kind in allowed if kind in items)


class ActiveCycle(Input):
    cycle_id: str


class AccountPreferences(Input):
    target_grade: Grade | None
    comparison_mode: Literal["strict", "grade", "combined"]


class AccountPreferencesPatch(AccountPreferences):
    expected_version: Nonnegative | None = None
    expected_target_grade: Grade | None = None
    expected_comparison_mode: Literal["strict", "grade", "combined"] | None = None
    target_grade: Grade | None = None
    comparison_mode: Literal["strict", "grade", "combined"] = "strict"


class SourceInput(Input):
    source_type: Name
    name: Name
    short_label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=12)]
    actual_grade: Grade
    active: Annotated[bool, Field(strict=True)] = True
    expected_version: Nonnegative | None = None
    request_id: Annotated[str, StringConstraints(min_length=1, max_length=100)] | None = None


class PendantFacts(Input):
    quality: Literal['orange','normal'] | None = None
    confirmed: Literal[True] | None = None
    item: Grade | None = None
    limit: Nonnegative | None = Field(default=None, le=8)
    level: Nonnegative | None = Field(default=None, le=8)
    gain: Nonnegative | None = None
    holes: Grade | None = Field(default=None, le=3)
    special: Literal[True] | None = None


class TemplateInput(Input):
    pendant: Annotated[str, StringConstraints(max_length=512)] | None = None

    @model_validator(mode='after')
    def valid_pendant(self):
        if self.pendant is not None:
            if self.equipment_type != 'pendant' and set(PendantFacts.model_validate_json(self.pendant).model_fields_set) - {'item','quality'}:
                raise ValueError('仅能关联装备编号和品质')
            facts = PendantFacts.model_validate_json(self.pendant)
            if (facts.level is None) != (facts.gain is None):
                raise ValueError('精炼等级和对应增量须成对填写')
            if facts.level == 0 and facts.gain != 0:
                raise ValueError('未精炼不能有精炼增量')
            if facts.level is not None and facts.limit is not None and facts.level > facts.limit:
                raise ValueError('精炼等级超过上限')
            if facts.holes and not self.has_constitution_socket:
                raise ValueError('请先确认有体质孔')
            self.pendant = facts.model_dump_json(exclude_none=True) if facts.model_dump(exclude_none=True) else None
        return self

    cycle_origin_id: Annotated[str, StringConstraints(min_length=1)]
    actual_grade: Grade
    catalog_constitution: Nonnegative | None = None
    equipment_type: Literal["hat", "chest", "belt", "weapon", "ranged", "wrist", "legs", "feet", "necklace", "pendant", "ring"]
    has_constitution_socket: bool | None = None
    green_stats_ok: bool | None = None
    base_constitution_override: Nonnegative | None = None
    name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ""
    note: Annotated[str, StringConstraints(max_length=2000)] = ""


class EquipInput(Input):
    expected_version: Nonnegative
    request_id: Annotated[str, StringConstraints(min_length=1, max_length=100)] | None = None
    template_id: str | None = None
    equipment: TemplateInput | None = None
    choices: 'EquipmentChoices | None' = None

    @model_validator(mode="after")
    def one_equipment(self):
        if (self.template_id is None) == (self.equipment is None):
            raise ValueError("template_id 和 equipment 必须且只能提供一项")
        return self


class AttachmentChoice(Input):
    state: Literal['unknown', 'none', 'configured'] = 'unknown'
    name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ''
    constitution: Nonnegative | None = None

    @model_validator(mode='after')
    def valid_choice(self):
        if self.state == 'configured':
            if not self.name and self.constitution is None:
                raise ValueError('请填写名称或已确认的体质贡献')
        elif self.name or self.constitution is not None:
            raise ValueError('未录入或确认无时，不能同时填写名称或数值')
        return self


class EquipmentChoices(Input):
    enchant: AttachmentChoice = Field(default_factory=AttachmentChoice)
    rainbow: AttachmentChoice = Field(default_factory=AttachmentChoice)


class GrowthSlotInput(Input):
    slot: Literal['hat','chest','belt','weapon','ranged','wrist','legs','feet','necklace','pendant','ring1','ring2']
    expected_version: Nonnegative
    refine_level: Annotated[int, Field(strict=True)] | None
    stone_state: Literal['unknown', 'none', 'set']
    stone_level: Annotated[int, Field(strict=True, ge=1, le=8)] | None

    @model_validator(mode='after')
    def valid_growth(self):
        if self.refine_level is not None and self.refine_level not in (0, 4, 6, 8):
            raise ValueError('精炼等级只能为 0、4、6、8 或未知')
        if (self.stone_state == 'set') != (self.stone_level is not None):
            raise ValueError('五行石等级与镶嵌状态不一致')
        return self


class GrowthInput(Input):
    slots: Annotated[list[GrowthSlotInput], Field(min_length=12, max_length=12)]
    expected_version: Nonnegative
    expected_cycle_id: str | None
    expected_cycle_version: Nonnegative | None
    additional_constitution: Nonnegative | None
    scope_confirmed: Annotated[bool, Field(strict=True)]

    @model_validator(mode='after')
    def valid_scope(self):
        if len({s.slot for s in self.slots}) != 12:
            raise ValueError('请提交 12 个不同部位')
        if self.scope_confirmed and (self.additional_constitution is None or self.expected_cycle_id is None):
            raise ValueError('核实计算口径前，请填写额外修正（确认没有时填 0）并选择当前周期')
        return self


class MutationInput(Input):
    request_id: Annotated[str, StringConstraints(min_length=1, max_length=100)]


class InventoryAdd(MutationInput):
    equipment: TemplateInput
    choices: EquipmentChoices = Field(default_factory=EquipmentChoices)
    quantity: Grade


class QuantityChange(MutationInput):
    expected_version: Nonnegative
    quantity: Nonnegative


class WarehouseClear(MutationInput):
    versions: dict[str, Nonnegative]


class InventoryEdit(InventoryAdd):
    expected_version: Nonnegative


class BatchEquipmentRow(Input):
    slot: str
    action: Literal['edit', 'new', 'warehouse', 'clear']
    expected_version: Nonnegative
    equipment: TemplateInput | None = None
    choices: EquipmentChoices | None = None
    warehouse_id: str | None = None
    expected_stock_version: Nonnegative | None = None

    @model_validator(mode='after')
    def valid_action(self):
        if self.action in ('edit', 'new'):
            if self.equipment is None or self.warehouse_id is not None:
                raise ValueError('手动录入或纠错必须提供装备')
        elif self.action == 'warehouse':
            if not self.warehouse_id or self.expected_stock_version is None or self.equipment is not None:
                raise ValueError('仓库穿戴必须提供库存及其版本')
        elif self.equipment is not None or self.warehouse_id is not None or self.choices is not None:
            raise ValueError('清除穿戴不能包含新装备')
        return self


class BatchEquipmentInput(Input):
    rows: Annotated[list[BatchEquipmentRow], Field(min_length=1, max_length=12)]

    @model_validator(mode='after')
    def unique_slots(self):
        if len({row.slot for row in self.rows}) != len(self.rows):
            raise ValueError('同一部位不能重复提交')
        return self


class BatchEquipmentApply(MutationInput):
    preview_id: str


class WarehouseBatchRow(Input):
    item_id: str | None = None
    expected_version: Nonnegative | None = None
    quantity: Grade
    equipment: TemplateInput
    choices: EquipmentChoices = Field(default_factory=EquipmentChoices)

    @model_validator(mode='after')
    def valid_target(self):
        if (self.item_id is None) != (self.expected_version is None):
            raise ValueError('更正库存需要记录及版本')
        return self


class WarehouseBatchInput(Input):
    rows: Annotated[list[WarehouseBatchRow], Field(min_length=1)]
    all_stock: dict[str, Nonnegative] | None = None

    @model_validator(mode='after')
    def unique_targets(self):
        targets = [row.item_id for row in self.rows if row.item_id is not None]
        if len(set(targets)) != len(targets):
            raise ValueError('同一库存配置不能重复提交')
        return self


class WarehouseEquip(MutationInput):
    character_id: str
    slot: str
    expected_version: Nonnegative
    expected_equipment_version: Nonnegative
    choices: EquipmentChoices | None = None


class StockExpectation(Input):
    id: str
    version: Nonnegative
    quantity: Grade


class DropTransfer(MutationInput):
    expected_stock: StockExpectation | None = None
    expected_version: Nonnegative
    quantity: Grade


class DropClear(MutationInput):
    expected_version: Nonnegative


class DropBatchRow(Input):
    expected_stock: StockExpectation | None = None
    id: str
    expected_version: Nonnegative


class DropBatchTransfer(MutationInput):
    rows: Annotated[list[DropBatchRow], Field(min_length=1, max_length=1000)]

    @model_validator(mode='after')
    def unique_rows(self):
        if len({row.id for row in self.rows}) != len(self.rows):
            raise ValueError('同一掉落不能重复选择')
        return self


EquipInput.model_rebuild()


StatType = Literal['hat', 'chest', 'belt', 'weapon', 'ranged', 'wrist', 'legs', 'feet', 'necklace', 'pendant', 'ring']


class BaseStatInput(Input):
    actual_grade: Grade
    equipment_type: StatType
    constitution: Nonnegative | None = None


class RefineStatInput(BaseStatInput):
    refine_level: Annotated[int, Field(strict=True)]

    @field_validator('refine_level')
    @classmethod
    def valid_refine(cls, value):
        if value not in (0, 4, 6, 8):
            raise ValueError('精炼等级只能为 0、4、6、8')
        return value


class StoneStatInput(Input):
    stone_level: Annotated[int, Field(strict=True, ge=1, le=8)]
    constitution: Nonnegative | None = None


class EnchantStatInput(Input):
    equipment_type: StatType
    name: Name
    constitution: Nonnegative | None = None


class RainbowStatInput(Input):
    name: Name
    constitution: Nonnegative | None = None


class BuffThresholdInput(Input):
    skill: Name
    stacks: Nonnegative
    threshold: Nonnegative | None = None


class CycleTablePreviewInput(Input):
    expected_version: Nonnegative
    rows: Annotated[list[dict[str, Any]], Field(max_length=5000)]


class CycleCsvPreviewInput(Input):
    expected_version: Nonnegative
    csv_text: Annotated[str, Field(max_length=2000000)]


class CycleCopyInput(Input):
    expected_version: Nonnegative
    name: Name


class CycleArchiveInput(Input):
    expected_version: Nonnegative
    archived: bool


class DataApplyInput(Input):
    confirm_replace: Annotated[bool, Field(strict=True)]


class GradeRule(Input):
    slot: StatType
    item: Grade | None = None
    quality: Literal['orange'] | None = None
    grade: Grade

    @model_validator(mode='after')
    def one_selector(self):
        if (self.item is None) == (self.quality is None):
            raise ValueError('请选择编号或品质')
        return self


class GradeSettings(Input):
    rules: list[GradeRule] = Field(max_length=1000)

    @model_validator(mode='after')
    def unique(self):
        if len({(r.slot, r.item) for r in self.rules}) != len(self.rules):
            raise ValueError('同一装备或类别不能重复设置')
        return self


class GradeUpdate(GradeSettings):
    version: Nonnegative
