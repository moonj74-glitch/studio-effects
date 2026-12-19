// VST3 factory entry for the studio-effects tremolo wrapper.
// Class UID is fixed (generated once for this plugin; do not change it or
// hosts will treat new builds as a different plugin).
#include "public.sdk/source/main/pluginfactory.h"

#include "tremolo_effect.h"

#define stringCompanyName "Jason Moon"
#define stringPluginName "SE Tremolo"
#define stringPluginVersion "0.1.0"

// Fixed class UID: b8b794a9-11e4-45e9-9a8a-12aae51a96b5 (16 bytes, inline)
BEGIN_FACTORY_DEF(stringCompanyName, "https://jasonmoon.org", "mailto:jason@jasonmoon.org")

DEF_CLASS2(INLINE_UID(0xb8, 0xb7, 0x94, 0xa9, 0x11, 0xe4, 0x45, 0xe9,
                       0x9a, 0x8a, 0x12, 0xaa, 0xe5, 0x1a, 0x96, 0xb5),
           PClassInfo::kManyInstances,     // cardinality
           kVstAudioEffectClass,           // component category (single component: processor+controller)
           stringPluginName,
           Vst::kDistributable,
           "Fx|Modulation",                // subcategory
           stringPluginVersion,
           kVstVersionString,
           se::SeTremoloEffect::createInstance)

END_FACTORY
