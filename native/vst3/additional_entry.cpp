#include "public.sdk/source/main/pluginfactory.h"
#include "additional_effect.h"

// Fixed distinct class IDs, one factory entry per existing DSP core.
BEGIN_FACTORY_DEF("Jason Moon", "https://jasonmoon.org", "")
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004001), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Sonic Maximizer", Vst::kDistributable, "Fx|EQ", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Sonic>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004002), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Loudness Maximizer", Vst::kDistributable, "Fx|Dynamics", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Loudness>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004003), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Harmonic Maximizer", Vst::kDistributable, "Fx|Distortion", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Harmonic>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004004), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Bass Enhancer", Vst::kDistributable, "Fx|EQ", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Bass>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004005), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Chorus", Vst::kDistributable, "Fx|Modulation", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Chorus>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004006), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Flanger", Vst::kDistributable, "Fx|Modulation", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Flanger>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004007), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Phaser", Vst::kDistributable, "Fx|Modulation", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Phaser>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004008), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Vibrato", Vst::kDistributable, "Fx|Modulation", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Vibrato>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x02004009), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Delay", Vst::kDistributable, "Fx|Delay", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Delay>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x0200400a), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Reverb", Vst::kDistributable, "Fx|Reverb", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Reverb>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x0200400b), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Compressor", Vst::kDistributable, "Fx|Dynamics", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Compressor>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x0200400c), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Gate", Vst::kDistributable, "Fx|Dynamics", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Gate>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x0200400d), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE EQ", Vst::kDistributable, "Fx|EQ", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Eq>)
DEF_CLASS2(INLINE_UID(0x8fd31866, 0x7f774221, 0xa330d50f, 0x0200400e), PClassInfo::kManyInstances,
           kVstAudioEffectClass, "SE Drive", Vst::kDistributable, "Fx|Distortion", "0.1.0", kVstVersionString,
           se::fx::AdditionalEffect::create<se::fx::EffectId::Drive>)
END_FACTORY
