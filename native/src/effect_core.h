// Shared real-time-safe native DSP contract for the additional effect wrappers.
#pragma once
#include "dsp_engine.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <initializer_list>
#include <memory>
#include <stdexcept>
#include <vector>

namespace se::fx {
struct Parameter {
  const char* name;
  double min, max, initial;
  const char* unit = "";
};

inline double clamp(double x, double lo, double hi) { return se::clampValue(x, lo, hi); }
inline double dbToLin(double db) { return std::pow(10.0, db / 20.0); }
inline double linToDb(double value) { return 20.0 * std::log10(std::max(value, 1e-12)); }

class Core {
 public:
  Core(double sampleRate, std::initializer_list<Parameter> params)
      : sr_(sampleRate), params_(params) {
    for (const auto& p : params_) values_.push_back(p.initial);
  }
  virtual ~Core() = default;
  const std::vector<Parameter>& parameters() const { return params_; }
  double get(std::size_t i) const { return values_.at(i); }
  bool set(std::size_t i, double value) {
    if (i >= values_.size() || !std::isfinite(value)) return false;
    values_[i] = clamp(value, params_[i].min, params_[i].max);
    changed(i);
    return true;
  }
  double sampleRate() const { return sr_; }
  virtual void process(float* left, float* right, std::size_t n) = 0;
  virtual void reset() = 0;
  virtual std::size_t tailSamples() const { return 0; }
  virtual std::size_t latencySamples() const { return 0; }
 protected:
  Core(double sampleRate, const std::vector<Parameter>& params) : sr_(sampleRate), params_(params) {
    for (const auto& p : params_) values_.push_back(p.initial);
  }
  double p(std::size_t i) const { return values_[i]; }
  virtual void changed(std::size_t) {}
  double sr_;
 private:
  std::vector<Parameter> params_;
  std::vector<double> values_;
};

class SoftClip {
 public:
  explicit SoftClip(double drive = 1) : drive(drive) {}
  double process(double x) const { const auto d=x*drive; if(d>1)return 2.0/3; if(d<-1)return -2.0/3; return d-d*d*d/3; }
  double drive;
};

class OnePoleLowpass {
 public:
  OnePoleLowpass(double sr, double cutoff) { setCutoff(cutoff,sr); }
  void setCutoff(double cutoff,double sr) {const double dt=1/sr,rc=1/(2*kPi*std::max(cutoff,1e-3)); a_=dt/(rc+dt);}
  double process(double x) { z_+=a_*(x-z_); return z_; }
  void reset(){z_=0;}
 private:
  double a_=0,z_=0;
};
class OnePoleHighpass {
 public:
  OnePoleHighpass(double sr,double cutoff):lp_(sr,cutoff){}
  void setCutoff(double cutoff,double sr){lp_.setCutoff(cutoff,sr);}
  double process(double x){return x-lp_.process(x);}
  void reset(){lp_.reset();}
 private: OnePoleLowpass lp_;
};

class Biquad {
 public:
  Biquad& lowpass(double sr,double f,double q){const double w=2*kPi*f/sr,c=std::cos(w),a=std::sin(w)/(2*q);return set((1-c)/2,1-c,(1-c)/2,1+a,-2*c,1-a);}
  Biquad& highpass(double sr,double f,double q){const double w=2*kPi*f/sr,c=std::cos(w),a=std::sin(w)/(2*q);return set((1+c)/2,-(1+c),(1+c)/2,1+a,-2*c,1-a);}
  Biquad& bandpass(double sr,double f,double q){const double w=2*kPi*f/sr,c=std::cos(w),a=std::sin(w)/(2*q);return set(a,0,-a,1+a,-2*c,1-a);}
  Biquad& peaking(double sr,double f,double q,double gain){const double A=std::pow(10.0,gain/40),w=2*kPi*f/sr,c=std::cos(w),a=std::sin(w)/(2*q);return set(1+a*A,-2*c,1-a*A,1+a/A,-2*c,1-a/A);}
  Biquad& lowshelf(double sr,double f,double q,double gain){const double A=std::pow(10.0,gain/40),w=2*kPi*f/sr,c=std::cos(w),a=std::sin(w)/(2*q),t=2*std::sqrt(A)*a;
    return set(A*((A+1)-(A-1)*c+t),2*A*((A-1)-(A+1)*c),A*((A+1)-(A-1)*c-t),(A+1)+(A-1)*c+t,-2*((A-1)+(A+1)*c),(A+1)+(A-1)*c-t);}
  Biquad& highshelf(double sr,double f,double q,double gain){const double A=std::pow(10.0,gain/40),w=2*kPi*f/sr,c=std::cos(w),a=std::sin(w)/(2*q),t=2*std::sqrt(A)*a;
    return set(A*((A+1)+(A-1)*c+t),-2*A*((A-1)+(A+1)*c),A*((A+1)+(A-1)*c-t),(A+1)-(A-1)*c+t,2*((A-1)-(A+1)*c),(A+1)-(A-1)*c-t);}
  double process(double x){const double y=b0_*x+b1_*x1_+b2_*x2_-a1_*y1_-a2_*y2_;x2_=x1_;x1_=x;y2_=y1_;y1_=y;return y;}
  void reset(){x1_=x2_=y1_=y2_=0;}
 private:
  Biquad& set(double b0,double b1,double b2,double a0,double a1,double a2){b0_=b0/a0;b1_=b1/a0;b2_=b2/a0;a1_=a1/a0;a2_=a2/a0;return *this;}
  double b0_=1,b1_=0,b2_=0,a1_=0,a2_=0,x1_=0,x2_=0,y1_=0,y2_=0;
};

class DelayLine {
 public:
  explicit DelayLine(double maxSamples):buf_(static_cast<std::size_t>(std::max(1.0,std::ceil(maxSamples)+2)),0){}
  void write(double x){buf_[w_]=static_cast<float>(x);w_=(w_+1)%buf_.size();}
  double read(double delaySamples) const {
    const auto d=clamp(delaySamples,0,static_cast<double>(buf_.size()-2));const auto i=static_cast<std::size_t>(std::floor(d));
    const auto p0=(w_+buf_.size()-1-i)%buf_.size(),p1=(p0+buf_.size()-1)%buf_.size();
    const double a=buf_[p0],b=buf_[p1];return a+(b-a)*(d-static_cast<double>(i));
  }
  void reset(){std::fill(buf_.begin(),buf_.end(),0);w_=0;}
 private:
  std::vector<float> buf_;std::size_t w_=0;
};

class EnvelopeFollower {
 public:
  EnvelopeFollower(double sr,double attack,double release){setTimes(attack,release,sr);}
  void setTimes(double attack,double release,double sr){aa_=std::exp(-1/(sr*std::max(attack,0.01)/1000));ar_=std::exp(-1/(sr*std::max(release,0.01)/1000));}
  double process(double x){const auto rect=std::abs(x),a=rect>z_?aa_:ar_;z_=a*z_+(1-a)*rect;return z_;}
  void reset(){z_=0;}
 private:
  double aa_=0,ar_=0,z_=0;
};
using Lfo = se::Lfo;
}  // namespace se::fx
